import "server-only"
import Anthropic from "@anthropic-ai/sdk"
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod"
import { z } from "zod"
import { bookKeys, keySetOf, sameBook } from "@/lib/core/bookIdentity"
import { fetchVolumeByTitleAuthor } from "@/lib/core/googleBooks"
import { normalizeAuthors, sanitizeYear } from "@/lib/core/normalize"
import { allBooksFor, type Book } from "./books"
import { CLAUDE_MODEL, claudeClient } from "./claude"
import { afterResponse, db, fromJson, toJson } from "./db"
import { UserError } from "./errors"
import { limit } from "./rate-limit"

// The ONE recommendation path (ported from convex/picks.ts). Claude reads the
// user's shelf — what they finished, how they rated it, what they wrote, what
// they want and what's sitting unread — and suggests books with a reason tied to
// those books. Every suggestion is checked against Google Books (a real book
// with a cover) and against the shelf and "not interested" list. Used by Recs
// ("Picked for you", cached in recPicks), "Ask for a book" (not cached), the
// Shelf's Read next card (the cached readNext) and the MCP recommend_books tool.
//
// Regeneration is lazy: finishing or rating a book sets staleSince, and the next
// read of the picks returns the cached set at once and rebuilds after the
// response (waitUntil). generatingSince keeps two runs from overlapping.

export type Pick = {
  title: string
  authors: string[]
  isbn?: string
  coverUrlFallback?: string
  workKey?: string
  firstPublishYear?: number
  pageCount?: number
  description?: string
  reason: string
}
type ReadNext = { bookId: string; reason: string }

const PICKS_SHOWN = 6
const CANDIDATES_ASKED = 10 // extra, since some fail verification or are already owned
const GENERATING_TIMEOUT_MS = 2 * 60_000

// What Claude returns. Structured output, so it's always this shape.
const ClaudePicks = z.object({
  picks: z.array(z.object({ title: z.string(), author: z.string(), reason: z.string() })),
  readNext: z.object({ title: z.string(), reason: z.string() }).nullable(),
})

// ── Shelf → prompt ───────────────────────────────────────────────────────────

const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s)
const line = (b: Book): string => {
  const bits = [`"${b.title}"${b.authors[0] ? ` by ${b.authors[0]}` : ""}`]
  if (b.rating) bits.push(`rated ${b.rating}/5`)
  if (b.review?.trim()) bits.push(`their review: "${clip(b.review.trim().replace(/\s+/g, " "), 280)}"`)
  return `- ${bits.join(" — ")}`
}

/** The shelf as plain text for the prompt, or null when there's nothing to go on. */
export const describeShelf = (books: Book[]): string | null => {
  const read = books
    .filter((b) => b.readStatus === "read")
    .sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0) || (b.finishedAt ?? 0) - (a.finishedAt ?? 0))
  const loved = read.filter((b) => (b.rating ?? 0) >= 4).slice(0, 40)
  const disliked = read.filter((b) => b.rating !== undefined && b.rating <= 2).slice(0, 15)
  const otherRead = read.filter((b) => !loved.includes(b) && !disliked.includes(b)).slice(0, 40)
  const reading = books.filter((b) => b.readStatus === "reading").slice(0, 10)
  const wanted = books.filter((b) => b.ownership === "wishlist").slice(0, 30)
  const unreadOwned = books.filter((b) => b.ownership === "owned" && b.readStatus === "unread").slice(0, 60)
  if (read.length + reading.length + wanted.length === 0) return null

  const section = (title: string, rows: Book[]): string => (rows.length ? `${title}:\n${rows.map(line).join("\n")}` : "")
  return [
    section("Loved (rated 4–5)", loved),
    section("Finished", otherRead),
    section("Didn't like (rated 1–2)", disliked),
    section("Reading now", reading),
    section("On their wishlist", wanted),
    section("Owned but not read yet", unreadOwned),
  ]
    .filter(Boolean)
    .join("\n\n")
}

const SYSTEM = `You recommend books to one reader, based only on their own shelf.

Rules:
- Suggest real, published books you are confident exist. Give the exact title and the main author.
- Never suggest a book already listed on their shelf (any section), or another edition of one.
- Each reason is ONE sentence (under 25 words) that names at least one specific book from their shelf and says what connects them: a theme, style, structure, setting or the thing their review praised. Never give generic reasons like "you like fiction" or "highly rated".
- Use ratings and reviews: lean toward what they loved and away from what they disliked.
- Vary the picks; don't give several books by one author.
- readNext: choose one title from "Owned but not read yet" that best fits what they're enjoying now, with a one-sentence reason in the same style. Use null if that section is empty.`

type Candidate = { title: string; author: string; reason: string }

/** One Claude call. `ask` turns it into "Ask for a book" (the request leads; no readNext). */
const askClaude = async (
  shelf: string,
  ask?: string,
): Promise<{ picks: Candidate[]; readNext: { title: string; reason: string } | null }> => {
  const request = ask
    ? `The reader is asking: "${clip(ask, 300)}"\n\nSuggest ${CANDIDATES_ASKED} books that answer that request and suit their taste. readNext must be null.`
    : `Suggest ${CANDIDATES_ASKED} books they haven't read.`
  const response = await claudeClient().messages.parse({
    model: CLAUDE_MODEL,
    max_tokens: 8000,
    output_config: { effort: "medium", format: zodOutputFormat(ClaudePicks) },
    system: SYSTEM,
    messages: [{ role: "user", content: `Their shelf:\n\n${shelf}\n\n${request}` }],
  })
  if (response.stop_reason === "refusal") throw new Error("Claude declined this request.")
  if (!response.parsed_output) throw new Error(`Claude returned no picks (stop: ${response.stop_reason}).`)
  return response.parsed_output
}

// ── Verification ─────────────────────────────────────────────────────────────

const surname = (name: string): string => name.trim().split(/\s+/).pop()?.toLowerCase() ?? ""

/** Look a candidate up in Google Books; null when it isn't a real match. */
const verify = async (c: Candidate): Promise<Pick | null> => {
  const vol = await fetchVolumeByTitleAuthor(c.title, c.author, { langRestrict: "en" })
  if (!vol) return null
  const want = surname(c.author)
  if (want && vol.authors.length && !vol.authors.some((a) => a.toLowerCase().includes(want))) return null
  // Some catalog records are ALL CAPS ("A WIZARD OF EARTH SEA"); Claude's casing reads better then.
  const shouting = (s: string): boolean => /[A-Z]/.test(s) && s === s.toUpperCase()
  const authors = vol.authors.length ? vol.authors : [c.author]
  return {
    title: shouting(vol.title) ? c.title : vol.title,
    authors: normalizeAuthors(authors.some(shouting) ? [c.author] : authors),
    isbn: vol.isbn,
    coverUrlFallback: vol.thumbnail,
    workKey: vol.id,
    firstPublishYear: sanitizeYear(vol.year),
    pageCount: vol.pageCount,
    description: vol.description,
    reason: c.reason,
  }
}

// ── Generation (shared by every caller) ──────────────────────────────────────

const dismissedKeysFor = async (userId: string): Promise<string[]> => {
  const { results } = await (await db()).prepare("SELECT key FROM dismissedBooks WHERE userId = ?").bind(userId).all<{ key: string }>()
  return results.map((r) => r.key)
}

/** Ask Claude, verify, and filter. Throws on a Claude/config failure. */
export const generate = async (userId: string, ask?: string): Promise<{ picks: Pick[]; readNext: ReadNext | null }> => {
  const books = await allBooksFor(userId)
  const shelf = describeShelf(books)
  if (!shelf) return { picks: [], readNext: null }

  const answer = await askClaude(shelf, ask)
  const onShelf = keySetOf(books)
  const blocked = new Set(await dismissedKeysFor(userId))
  const verified = await Promise.all(answer.picks.map(verify))

  const picks: Pick[] = []
  const seen = new Set<string>()
  for (const p of verified) {
    if (!p || picks.length >= PICKS_SHOWN) continue
    const keys = bookKeys(p)
    if (keys.some((k) => onShelf.has(k) || blocked.has(k) || seen.has(k))) continue
    if (books.some((b) => sameBook(b, p))) continue
    keys.forEach((k) => seen.add(k))
    picks.push(p)
  }

  const want = answer.readNext
  const nextBook =
    want &&
    books.find((b) => b.ownership === "owned" && b.readStatus === "unread" && sameBook(b, { title: want.title, authors: b.authors }))
  return { picks, readNext: nextBook && want ? { bookId: nextBook._id, reason: want.reason } : null }
}

// ── Cache (recPicks) ─────────────────────────────────────────────────────────

type CacheRow = {
  userId: string
  picks: string
  readNext: string | null
  generatedAt: number | null
  generatingSince: number | null
  staleSince: number | null
  error: string | null
}

const cacheRow = async (userId: string): Promise<CacheRow | null> =>
  await (await db()).prepare("SELECT * FROM recPicks WHERE userId = ?").bind(userId).first<CacheRow>()

const isGenerating = (row: CacheRow | null): boolean =>
  row?.generatingSince != null && Date.now() - row.generatingSince < GENERATING_TIMEOUT_MS

/** Claim the generation slot atomically; false when another run started recently. */
const claim = async (userId: string): Promise<boolean> => {
  const now = Date.now()
  const res = await (await db())
    .prepare(
      `INSERT INTO recPicks (userId, picks, generatingSince) VALUES (?, '[]', ?)
       ON CONFLICT(userId) DO UPDATE SET generatingSince = excluded.generatingSince
       WHERE recPicks.generatingSince IS NULL OR recPicks.generatingSince < ?`,
    )
    .bind(userId, now, now - GENERATING_TIMEOUT_MS)
    .run()
  return (res.meta.changes ?? 0) > 0
}

/** Generate + store, if no other run holds the slot. Errors are stored, not thrown;
 *  a failure keeps the last good picks. */
export const regenerate = async (userId: string): Promise<void> => {
  if (!(await claim(userId))) return
  const startedAt = Date.now()
  const d = await db()
  // Still stale if the shelf changed again while this run was in flight.
  const clearStale = "staleSince = CASE WHEN staleSince > ? THEN staleSince ELSE NULL END"
  try {
    const { picks, readNext } = await generate(userId)
    await d
      .prepare(`UPDATE recPicks SET picks = ?, readNext = ?, generatedAt = ?, error = NULL, generatingSince = NULL, ${clearStale} WHERE userId = ?`)
      .bind(toJson(picks), toJson(readNext), Date.now(), startedAt, userId)
      .run()
  } catch (err) {
    console.error("picks generation failed", err)
    const error = err instanceof Anthropic.APIError ? `Claude API error ${err.status}` : String(err)
    await d
      .prepare(`UPDATE recPicks SET error = ?, generatingSince = NULL, ${clearStale} WHERE userId = ?`)
      .bind(error.slice(0, 500), startedAt, userId)
      .run()
  }
}

/** Finishing or rating a book makes the cached picks out of date. The next read
 *  of the picks rebuilds them (see getPicks). No-op before the first generation. */
export const markPicksStale = async (userId: string): Promise<void> => {
  await (await db()).prepare("UPDATE recPicks SET staleSince = ? WHERE userId = ?").bind(Date.now(), userId).run()
}

/** The cached picks for Recs and Read next; null = never generated. A stale
 *  cache is returned as-is and rebuilt after the response. */
export const getPicks = async (userId: string) => {
  const row = await cacheRow(userId)
  if (!row) return null
  const stale = row.staleSince != null
  if (stale && !isGenerating(row)) await afterResponse(regenerate(userId))
  const [dismissed, books] = await Promise.all([dismissedKeysFor(userId), allBooksFor(userId)])
  const blocked = new Set(dismissed)
  const onShelf = keySetOf(books)
  return {
    // Hide a just-dismissed or just-added pick right away, without regenerating.
    picks: fromJson<Pick[]>(row.picks, []).filter(
      (p) => !bookKeys(p).some((k) => blocked.has(k) || onShelf.has(k)) && !books.some((b) => sameBook(b, p)),
    ),
    readNext: fromJson<ReadNext | null>(row.readNext, null),
    generatedAt: row.generatedAt,
    generating: isGenerating(row) || stale,
    error: row.error,
  }
}

/** First Recs visit (nothing cached) or the refresh button. Rate-limited. */
export const refreshPicks = async (userId: string, force: boolean): Promise<void> => {
  const row = await cacheRow(userId)
  if (row?.generatedAt && !force) return
  if (!(await limit("picksRefresh", userId)).ok) throw new UserError("You've refreshed a lot — try again in a few minutes.")
  await regenerate(userId)
}

/** "Ask for a book": a free-text request answered from the reader's shelf. Not cached. */
export const askForBook = async (userId: string, query: string): Promise<Pick[]> => {
  const ask = query.trim()
  if (ask.length < 3) throw new UserError("Say a little more about what you're after.")
  if (!(await limit("askForBook", userId)).ok) throw new UserError("That's a lot of asks — try again in a few minutes.")
  try {
    return (await generate(userId, ask)).picks
  } catch (err) {
    console.error("askForBook failed", err)
    throw new UserError("Couldn't get suggestions right now. Try again in a minute.")
  }
}

/** The MCP recommend_books tool: the cached picks, generating them if there are none or they're stale. */
export const picksForUser = async (userId: string): Promise<{ picks: Pick[]; error: string | null }> => {
  let row = await cacheRow(userId)
  if (!row?.generatedAt || row.staleSince != null) {
    await regenerate(userId)
    row = await cacheRow(userId)
  }
  return { picks: fromJson<Pick[]>(row?.picks, []), error: row?.error ?? null }
}

// ── "Not interested" ─────────────────────────────────────────────────────────

export const dismissPick = async (userId: string, key: string): Promise<void> => {
  await (await db())
    .prepare("INSERT OR IGNORE INTO dismissedBooks (userId, key, createdAt) VALUES (?, ?, ?)")
    .bind(userId, key, Date.now())
    .run()
}

export const undismissPick = async (userId: string, key: string): Promise<void> => {
  await (await db()).prepare("DELETE FROM dismissedBooks WHERE userId = ? AND key = ?").bind(userId, key).run()
}
