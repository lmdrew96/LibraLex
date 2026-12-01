import "server-only"
import { normalizeAuthors, sanitizeYear } from "@/lib/core/normalize"
import {
  addOrMoveBook,
  allBooksFor,
  assertValidBookEdit,
  listBooks,
  patchBook,
  readStatusStamps,
  type AddInput,
  type AddResult,
  type Book,
  type Ownership,
  type ReadStatus,
} from "./books"
import { afterResponse, db } from "./db"
import { enrichBookById } from "./books"
import { markPicksStale } from "./picks"
import { areFriends, getInbox, markAllRead, profileFor, sendRec, getFriends, type RecSnapshot } from "./social"
import { UserError } from "./errors"

// Data layer for the MCP door (lib/server/mcp.ts), ported from convex/mcpData.ts.
// Every function takes the userId the door resolved from the URL token — an MCP
// request carries no session cookie. Reads project to a compact, chat-friendly
// shape and never leak internal ids. Same function names as the Convex version,
// so the tool dispatcher reads the same.

type UserArg = { userId: string }

export type McpBook = {
  title: string
  authors: string[]
  ownership: Ownership
  readStatus: ReadStatus
  firstPublishYear?: number
  pageCount?: number
  rating?: number
  isbn?: string
}

const toMcpBook = (b: Book): McpBook => ({
  title: b.title,
  authors: b.authors,
  ownership: b.ownership,
  readStatus: b.readStatus,
  firstPublishYear: b.firstPublishYear,
  pageCount: b.pageCount,
  rating: b.rating,
  isbn: b.isbn,
})

const enrichLater = (id: string): Promise<void> => afterResponse(enrichBookById(id))

export const listBooksForUser = async ({ userId, ownership, readStatus }: UserArg & { ownership?: Ownership; readStatus?: ReadStatus }) =>
  (await listBooks(userId, { ownership, readStatus })).map(toMcpBook)

export const currentlyReadingForUser = async ({ userId }: UserArg) =>
  (await listBooks(userId, { readStatus: "reading" }))
    .sort((a, b) => (b.startedAt ?? b.addedAt) - (a.startedAt ?? a.addedAt))
    .map(toMcpBook)

export const wishlistForUser = async ({ userId }: UserArg) => (await listBooks(userId, { ownership: "wishlist" })).map(toMcpBook)

export const timeZoneForUser = async ({ userId }: UserArg) => (await profileFor(userId))?.timeZone

// ── Title resolution ("I finished Dune", not a book id) ──────────────────────

const normalizeTitle = (s: string): string => s.trim().toLowerCase().replace(/\s+/g, " ")

const briefBook = (b: Book) => ({
  title: b.title,
  authors: b.authors,
  ownership: b.ownership,
  readStatus: b.readStatus,
  firstPublishYear: b.firstPublishYear,
})

// Exact normalized-title match wins; only with no exact hit does it broaden to
// substring, so "Dune" lands on "Dune" even when "Dune Messiah" is shelved too.
const matchBooksByTitle = (rows: Book[], title: string, author?: string): Book[] => {
  const qt = normalizeTitle(title)
  const qa = author ? normalizeTitle(author) : undefined
  const scoped = qa ? rows.filter((b) => b.authors.some((a) => normalizeTitle(a).includes(qa))) : rows
  const exact = scoped.filter((b) => normalizeTitle(b.title) === qt)
  return exact.length ? exact : scoped.filter((b) => normalizeTitle(b.title).includes(qt))
}

type MatchResult =
  | { status: "not_found"; title: string }
  | { status: "ambiguous"; matches: ReturnType<typeof briefBook>[] }
  | { status: "ok"; book: Book }

const resolveOne = (rows: Book[], title: string, author?: string): MatchResult => {
  const matches = matchBooksByTitle(rows, title, author)
  if (matches.length === 0) return { status: "not_found", title }
  if (matches.length > 1) return { status: "ambiguous", matches: matches.map(briefBook) }
  return { status: "ok", book: matches[0] }
}

// ── Writes ───────────────────────────────────────────────────────────────────

/** Add a book to any shelf from chat. Same shared add path as the web app. */
export const addBookForUser = async ({ userId, ...input }: UserArg & AddInput): Promise<AddResult> =>
  addOrMoveBook(userId, input, enrichLater)

/** "I finished Dune, 5 stars": resolve by title, apply the web's rules and stamps. */
export const setReadingStatusForUser = async (args: UserArg & { title: string; author?: string; readStatus?: ReadStatus; rating?: number; review?: string }) => {
  const match = resolveOne(await allBooksFor(args.userId), args.title, args.author)
  if (match.status !== "ok") return match
  const book = match.book
  try {
    assertValidBookEdit(book, { readStatus: args.readStatus, rating: args.rating, review: args.review })
  } catch (err) {
    if (err instanceof UserError) throw new Error(err.message)
    throw err
  }
  const updates: Partial<Record<keyof Book, unknown>> = {}
  if (args.readStatus !== undefined) Object.assign(updates, { readStatus: args.readStatus }, readStatusStamps(book, args.readStatus, Date.now()))
  if (args.rating !== undefined) updates.rating = args.rating
  if (args.review !== undefined) updates.review = args.review
  await patchBook(book._id, updates)

  const finished = args.readStatus === "read" && book.readStatus !== "read"
  const rated = args.rating !== undefined && args.rating !== book.rating
  if (finished || rated) await markPicksStale(args.userId)
  return {
    status: "updated" as const,
    title: book.title,
    readStatus: args.readStatus ?? book.readStatus,
    rating: args.rating ?? book.rating,
  }
}

// ── Reading stats ────────────────────────────────────────────────────────────

/** "How's my reading year going?" — startOfYear is the user's local Jan 1. */
export const readingStatsForUser = async ({ userId, startOfYear }: UserArg & { startOfYear: number }) => {
  const books = await allBooksFor(userId)
  const read = books.filter((b) => b.readStatus === "read")
  const finishedThisYear = read.filter((b) => b.finishedAt !== undefined && b.finishedAt >= startOfYear)
  const sumPages = (rows: Book[]): number => rows.reduce((s, b) => s + (typeof b.pageCount === "number" ? b.pageCount : 0), 0)
  const ratings = books.map((b) => b.rating).filter((r): r is number => typeof r === "number")
  const ratingDistribution: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 }
  for (const r of ratings) {
    const k = Math.round(r)
    if (k >= 1 && k <= 5) ratingDistribution[k] += 1
  }
  const averageRating = ratings.length ? Math.round((ratings.reduce((s, r) => s + r, 0) / ratings.length) * 10) / 10 : null
  return {
    booksRead: read.length,
    booksReadThisYear: finishedThisYear.length,
    currentlyReading: books.filter((b) => b.readStatus === "reading").length,
    toRead: books.filter((b) => b.readStatus === "unread").length,
    pagesReadThisYear: sumPages(finishedThisYear),
    pagesReadAllTime: sumPages(read),
    averageRating,
    ratedCount: ratings.length,
    ratingDistribution,
    shelf: {
      owned: books.filter((b) => b.ownership === "owned").length,
      wishlist: books.filter((b) => b.ownership === "wishlist").length,
      dontOwn: books.filter((b) => b.ownership === "none").length,
      total: books.length,
    },
  }
}

// ── Friend recs from chat ────────────────────────────────────────────────────

export const inboxForUser = async ({ userId }: UserArg) =>
  (await getInbox(userId)).map((rec) => ({
    title: rec.title,
    authors: rec.authors,
    from: rec.from?.displayName ?? "A friend",
    message: rec.message,
    status: rec.status,
    firstPublishYear: rec.firstPublishYear,
  }))

/** Opening the inbox from chat counts as reading it (clears the web badge). */
export const markInboxReadForUser = async ({ userId }: UserArg) => markAllRead(userId)

/** Accept or dismiss a friend's rec from chat, by title (and optionally sender). */
export const actOnRecForUser = async (args: UserArg & { title: string; from?: string; action: "accept" | "dismiss"; ownership?: "owned" | "wishlist" }) => {
  const recs = await getInbox(args.userId)
  const withSender = recs.map((rec) => ({ rec, from: rec.from?.displayName ?? "A friend" }))
  const qt = normalizeTitle(args.title)
  const qf = args.from ? normalizeTitle(args.from) : undefined
  const scoped = qf ? withSender.filter((r) => normalizeTitle(r.from).includes(qf)) : withSender
  const exact = scoped.filter((r) => normalizeTitle(r.rec.title) === qt)
  const matches = exact.length ? exact : scoped.filter((r) => normalizeTitle(r.rec.title).includes(qt))

  if (matches.length === 0) return { status: "not_found" as const, title: args.title }
  if (matches.length > 1) {
    return { status: "ambiguous" as const, matches: matches.map((r) => ({ title: r.rec.title, authors: r.rec.authors, from: r.from })) }
  }
  const { rec, from } = matches[0]
  const d = await db()
  if (args.action === "dismiss") {
    await d.prepare("DELETE FROM recommendations WHERE id = ?").bind(rec._id).run()
    return { status: "dismissed" as const, title: rec.title, from }
  }
  const result = await addOrMoveBook(
    args.userId,
    {
      title: rec.title,
      authors: rec.authors,
      isbn: rec.isbn,
      coverId: rec.coverId,
      coverUrlFallback: rec.coverUrlFallback,
      workKey: rec.workKey,
      firstPublishYear: rec.firstPublishYear,
      pageCount: rec.pageCount,
      ownership: args.ownership ?? "wishlist",
    },
    enrichLater,
  )
  await d.prepare("DELETE FROM recommendations WHERE id = ?").bind(rec._id).run()
  return { status: "accepted" as const, title: rec.title, from, shelf: result.ownership, alreadyHad: result.status !== "added" }
}

/** Accepted friends as { userId, displayName }, for resolving a chat-named recipient. */
export const friendsForUser = async ({ userId }: UserArg) =>
  (await getFriends(userId)).map((f) => ({ userId: f.userId, displayName: f.displayName }))

/** The sender's own copy of a book, to carry into a rec (keeps their cover/biblio). */
export const findBookSnapshotForUser = async ({ userId, title, author }: UserArg & { title: string; author?: string }): Promise<RecSnapshot | null> => {
  const b = matchBooksByTitle(await allBooksFor(userId), title, author)[0]
  if (!b) return null
  return {
    title: b.title,
    authors: b.authors,
    isbn: b.isbn,
    coverId: b.coverId,
    coverUrlFallback: b.coverUrlFallback,
    coverKey: b.coverKey,
    workKey: b.workKey,
    firstPublishYear: b.firstPublishYear,
    pageCount: b.pageCount,
  }
}

/** Send a friend a rec from chat. Errors come back as a status, not a throw, so chat can relay them. */
export const sendRecForUser = async ({ userId, toUserId, message, ...book }: UserArg & RecSnapshot & { toUserId: string; message?: string }) => {
  if (toUserId === userId) return { status: "error" as const, message: "You can't recommend a book to yourself." }
  if (!(await areFriends(userId, toUserId))) return { status: "error" as const, message: "You can only recommend books to friends." }
  try {
    await sendRec(userId, toUserId, { ...book, authors: normalizeAuthors(book.authors), firstPublishYear: sanitizeYear(book.firstPublishYear) }, message)
  } catch (err) {
    if (err instanceof UserError) return { status: "error" as const, message: err.message }
    throw err
  }
  return { status: "sent" as const }
}
