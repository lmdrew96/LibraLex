import Anthropic from "@anthropic-ai/sdk"
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod"
import { z } from "zod"
import { ConvexError, v, type Infer } from "convex/values"
import { action, internalAction, internalMutation, internalQuery, mutation, query } from "./_generated/server"
import type { ActionCtx, MutationCtx } from "./_generated/server"
import { internal } from "./_generated/api"
import type { Doc, Id } from "./_generated/dataModel"
import { bookKeys, keySetOf, sameBook } from "../lib/core/bookIdentity"
import { CLAUDE_MODEL, claudeClient } from "../lib/server/claude"
import { fetchVolumeByTitleAuthor } from "../lib/core/googleBooks"
import { normalizeAuthors, sanitizeYear } from "../lib/core/normalize"
import { rateLimiter } from "./rateLimits"
import { getUserId, requireUserId } from "./util"

// The ONE recommendation path. Claude reads the user's shelf — what they
// finished, how they rated it, what they wrote, what they want and what's
// sitting unread — and suggests books with a reason tied to those books. Every
// suggestion is then checked against Google Books (so it's a real book with a
// cover) and against the shelf and "not interested" list. Used by the Recs page
// ("Picked for you", cached in recPicks), "Ask for a book" (not cached), the
// Shelf's Read next card (the cached readNext) and the MCP recommend_books tool.

// ── Shapes ───────────────────────────────────────────────────────────────────

export const pickValidator = v.object({
  title: v.string(),
  authors: v.array(v.string()),
  isbn: v.optional(v.string()),
  coverUrlFallback: v.optional(v.string()),
  workKey: v.optional(v.string()),
  firstPublishYear: v.optional(v.number()),
  pageCount: v.optional(v.number()),
  description: v.optional(v.string()),
  reason: v.string(),
})
export type Pick = Infer<typeof pickValidator>

const PICKS_SHOWN = 6
const CANDIDATES_ASKED = 10 // extra, since some fail verification or are already owned
const REGENERATE_DELAY_MS = 90_000 // lets a burst of ratings settle into one call
const GENERATING_TIMEOUT_MS = 2 * 60_000

// What Claude returns. Structured output, so it's always this shape.
const ClaudePicks = z.object({
  picks: z.array(z.object({ title: z.string(), author: z.string(), reason: z.string() })),
  readNext: z.object({ title: z.string(), reason: z.string() }).nullable(),
})

// ── Shelf → prompt ───────────────────────────────────────────────────────────

const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s)
const line = (b: Doc<"books">): string => {
  const bits = [`"${b.title}"${b.authors[0] ? ` by ${b.authors[0]}` : ""}`]
  if (b.rating) bits.push(`rated ${b.rating}/5`)
  if (b.review?.trim()) bits.push(`their review: "${clip(b.review.trim().replace(/\s+/g, " "), 280)}"`)
  return `- ${bits.join(" — ")}`
}

/** The shelf as plain text for the prompt, or null when there's nothing to go on. */
export const describeShelf = (books: Doc<"books">[]): string | null => {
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

  const section = (title: string, rows: Doc<"books">[]): string =>
    rows.length ? `${title}:\n${rows.map(line).join("\n")}` : ""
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

/** One Claude call. `ask` turns it into "Ask for a book" (the reader's request
 *  leads; readNext is skipped). */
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
  return {
    title: vol.title,
    authors: normalizeAuthors(vol.authors.length ? vol.authors : [c.author]),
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

export const _shelfFor = internalQuery({
  args: { userId: v.string() },
  handler: async (ctx, { userId }) => {
    const books = await ctx.db
      .query("books")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .collect()
    const dismissed = await ctx.db
      .query("dismissedBooks")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .collect()
    return { books, dismissedKeys: dismissed.map((d) => d.key) }
  },
})

type Generated = { picks: Pick[]; readNext: { bookId: Id<"books">; reason: string } | null }

/** Ask Claude, verify, and filter. Throws on a Claude/config failure. */
export const generate = async (ctx: ActionCtx, userId: string, ask?: string): Promise<Generated> => {
  const { books, dismissedKeys } = await ctx.runQuery(internal.picks._shelfFor, { userId })
  const shelf = describeShelf(books)
  if (!shelf) return { picks: [], readNext: null }

  const answer = await askClaude(shelf, ask)
  const onShelf = keySetOf(books)
  const blocked = new Set(dismissedKeys)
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

  const nextBook =
    answer.readNext &&
    books.find(
      (b) =>
        b.ownership === "owned" &&
        b.readStatus === "unread" &&
        sameBook(b, { title: answer.readNext!.title, authors: b.authors }),
    )
  return { picks, readNext: nextBook ? { bookId: nextBook._id, reason: answer.readNext!.reason } : null }
}

// ── Cache (recPicks) ─────────────────────────────────────────────────────────

const rowFor = async (ctx: MutationCtx, userId: string): Promise<Doc<"recPicks"> | null> =>
  await ctx.db
    .query("recPicks")
    .withIndex("by_userId", (q) => q.eq("userId", userId))
    .unique()

/** Claim the generation slot; false when another run started recently. */
export const _claim = internalMutation({
  args: { userId: v.string() },
  handler: async (ctx, { userId }): Promise<boolean> => {
    const row = await rowFor(ctx, userId)
    const now = Date.now()
    if (row?.generatingSince && now - row.generatingSince < GENERATING_TIMEOUT_MS) return false
    if (row) await ctx.db.patch(row._id, { generatingSince: now })
    else await ctx.db.insert("recPicks", { userId, picks: [], generatingSince: now })
    return true
  },
})

export const _save = internalMutation({
  args: {
    userId: v.string(),
    picks: v.array(pickValidator),
    readNext: v.optional(v.object({ bookId: v.id("books"), reason: v.string() })),
    error: v.optional(v.string()),
    startedAt: v.number(),
  },
  handler: async (ctx, { userId, picks, readNext, error, startedAt }) => {
    const row = await rowFor(ctx, userId)
    if (!row) return
    // A failure keeps the last good picks; only the error and the slot change.
    const result = error ? { error } : { picks, readNext, error: undefined, generatedAt: Date.now() }
    // Still stale if the shelf changed again while this run was in flight.
    const staleSince = row.staleSince !== undefined && row.staleSince > startedAt ? row.staleSince : undefined
    await ctx.db.patch(row._id, { ...result, staleSince, generatingSince: undefined })
  },
})

/** Generate + store, if no other run holds the slot. Errors are stored, not thrown. */
const regenerate = async (ctx: ActionCtx, userId: string): Promise<void> => {
  if (!(await ctx.runMutation(internal.picks._claim, { userId }))) return
  const startedAt = Date.now()
  try {
    const { picks, readNext } = await generate(ctx, userId)
    await ctx.runMutation(internal.picks._save, { userId, picks, readNext: readNext ?? undefined, startedAt })
  } catch (err) {
    console.error("picks generation failed", err)
    const error = err instanceof Anthropic.APIError ? `Claude API error ${err.status}` : String(err)
    await ctx.runMutation(internal.picks._save, { userId, picks: [], error, startedAt })
  }
}

/** Finishing or rating a book makes the cached picks out of date. Called from
 *  every write path that does that (books.updateBook, the MCP door); schedules
 *  one regeneration shortly after, so a burst of edits costs one Claude call. */
export const markPicksStale = async (ctx: MutationCtx, userId: string): Promise<void> => {
  const row = await rowFor(ctx, userId)
  if (!row) return // never generated — the first Recs visit will
  await ctx.db.patch(row._id, { staleSince: Date.now() })
  await ctx.scheduler.runAfter(REGENERATE_DELAY_MS, internal.picks.regenerateIfStale, { userId })
}

export const regenerateIfStale = internalAction({
  args: { userId: v.string() },
  handler: async (ctx, { userId }) => {
    const row = await ctx.runQuery(internal.picks._row, { userId })
    if (row?.staleSince !== undefined) await regenerate(ctx, userId)
  },
})

export const _row = internalQuery({
  args: { userId: v.string() },
  handler: async (ctx, { userId }) =>
    await ctx.db
      .query("recPicks")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .unique(),
})

// ── Public API ───────────────────────────────────────────────────────────────

/** The cached picks for the Recs page and Read next card. null = never generated. */
export const getPicks = query({
  args: {},
  handler: async (ctx) => {
    const userId = await getUserId(ctx)
    if (!userId) return null
    const row = await ctx.db
      .query("recPicks")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .unique()
    if (!row) return null
    const dismissed = await ctx.db
      .query("dismissedBooks")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .collect()
    const blocked = new Set(dismissed.map((d) => d.key))
    return {
      // Hide a just-dismissed pick right away, without regenerating.
      picks: row.picks.filter((p) => !bookKeys(p).some((k) => blocked.has(k))),
      readNext: row.readNext ?? null,
      generatedAt: row.generatedAt ?? null,
      generating: row.generatingSince !== undefined && Date.now() - row.generatingSince < GENERATING_TIMEOUT_MS,
      error: row.error ?? null,
    }
  },
})

/** First Recs visit (nothing cached) or the refresh button. */
export const refreshPicks = action({
  args: { force: v.optional(v.boolean()) },
  handler: async (ctx, { force }) => {
    const userId = await requireUserId(ctx)
    const row = await ctx.runQuery(internal.picks._row, { userId })
    if (row?.generatedAt && !force) return
    const { ok } = await rateLimiter.limit(ctx, "picksRefresh", { key: userId })
    if (!ok) throw new ConvexError("You've refreshed a lot — try again in a few minutes.")
    await regenerate(ctx, userId)
  },
})

/** "Ask for a book": a free-text request answered from the reader's shelf. Not cached. */
export const askForBook = action({
  args: { query: v.string() },
  handler: async (ctx, args): Promise<Pick[]> => {
    const userId = await requireUserId(ctx)
    const ask = args.query.trim()
    if (ask.length < 3) throw new ConvexError("Say a little more about what you're after.")
    const { ok } = await rateLimiter.limit(ctx, "askForBook", { key: userId })
    if (!ok) throw new ConvexError("That's a lot of asks — try again in a few minutes.")
    try {
      return (await generate(ctx, userId, ask)).picks
    } catch (err) {
      console.error("askForBook failed", err)
      throw new ConvexError("Couldn't get suggestions right now. Try again in a minute.")
    }
  },
})

/** The MCP recommend_books tool: the cached picks, generating them if there are none. */
export const picksForUser = internalAction({
  args: { userId: v.string() },
  handler: async (ctx, { userId }): Promise<{ picks: Pick[]; error: string | null }> => {
    let row = await ctx.runQuery(internal.picks._row, { userId })
    if (!row?.generatedAt) {
      await regenerate(ctx, userId)
      row = await ctx.runQuery(internal.picks._row, { userId })
    }
    return { picks: row?.picks ?? [], error: row?.error ?? null }
  },
})

// ── "Not interested" ─────────────────────────────────────────────────────────

// Mark a book "not interested" by its cross-shelf key. Idempotent. Dismissed
// books never come back in picks (filtered at generation and at read).
export const dismissPick = mutation({
  args: { key: v.string() },
  handler: async (ctx, { key }) => {
    const me = await requireUserId(ctx)
    const existing = await ctx.db
      .query("dismissedBooks")
      .withIndex("by_user_key", (q) => q.eq("userId", me).eq("key", key))
      .unique()
    if (existing) return
    await ctx.db.insert("dismissedBooks", { userId: me, key, createdAt: Date.now() })
  },
})

// Undo a dismissal (the toast's Undo).
export const undismissPick = mutation({
  args: { key: v.string() },
  handler: async (ctx, { key }) => {
    const me = await requireUserId(ctx)
    const existing = await ctx.db
      .query("dismissedBooks")
      .withIndex("by_user_key", (q) => q.eq("userId", me).eq("key", key))
      .unique()
    if (existing) await ctx.db.delete(existing._id)
  },
})
