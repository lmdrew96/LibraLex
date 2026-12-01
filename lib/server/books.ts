import "server-only"
import { bookKey, sameBook } from "@/lib/core/bookIdentity"
import { catalogCorrection, type CatalogCorrection } from "@/lib/core/catalogCorrection"
import { enrichBook } from "@/lib/core/enrich"
import { normalizeAuthors, normalizeSubjects, sanitizeYear } from "@/lib/core/normalize"
import { covers, db, fromJson, newId, toJson } from "./db"
import { assertMaxLength, TEXT_LIMITS, UserError } from "./errors"

// Books: the shelf relationship + bibliographic fields, one D1 row per copy.
// Ported from convex/books.ts + convex/shelfAdd.ts. The API shape keeps Convex's
// `_id` field name so the client's types and code carry over unchanged.

export type Ownership = "owned" | "wishlist" | "none"
export type ReadStatus = "unread" | "reading" | "read"

export type Book = {
  _id: string
  userId: string
  title: string
  authors: string[]
  isbn?: string
  coverId?: number
  coverUrlFallback?: string
  coverKey?: string
  coverUrl?: string // the uploaded cover, served from R2
  workKey?: string
  firstPublishYear?: number
  pageCount?: number
  description?: string
  categories?: string[]
  subjects?: string[]
  averageRating?: number
  ratingsCount?: number
  ownership: Ownership
  readStatus: ReadStatus
  rating?: number
  review?: string
  startedAt?: number
  finishedAt?: number
  addedAt: number
}

type Row = Record<string, unknown>
const opt = <T>(v: unknown): T | undefined => (v === null || v === undefined ? undefined : (v as T))

/** Where an uploaded cover is served (app/api/covers/[...key]/route.ts). Keys
 *  are "covers/<bookId>/<uuid>" — URL-safe as-is. */
export const coverUrlFor = (key: string | undefined): string | undefined => (key ? `/api/${key}` : undefined)

export const toBook = (r: Row): Book => ({
  _id: r.id as string,
  userId: r.userId as string,
  title: r.title as string,
  authors: fromJson<string[]>(r.authors, []),
  isbn: opt(r.isbn),
  coverId: opt(r.coverId),
  coverUrlFallback: opt(r.coverUrlFallback),
  coverKey: opt(r.coverKey),
  coverUrl: coverUrlFor(opt(r.coverKey)),
  workKey: opt(r.workKey),
  firstPublishYear: opt(r.firstPublishYear),
  pageCount: opt(r.pageCount),
  description: opt(r.description),
  categories: opt(fromJson<string[] | null>(r.categories, null)),
  subjects: opt(fromJson<string[] | null>(r.subjects, null)),
  averageRating: opt(r.averageRating),
  ratingsCount: opt(r.ratingsCount),
  ownership: r.ownership as Ownership,
  readStatus: r.readStatus as ReadStatus,
  rating: opt(r.rating),
  review: opt(r.review),
  startedAt: opt(r.startedAt),
  finishedAt: opt(r.finishedAt),
  addedAt: r.addedAt as number,
})

const JSON_COLUMNS = new Set(["authors", "categories", "subjects"])

/** UPDATE books SET … for the given fields. undefined = leave alone, null = clear. */
export const patchBook = async (id: string, patch: Partial<Record<keyof Book, unknown>>): Promise<void> => {
  const entries = Object.entries(patch).filter(([k, v]) => v !== undefined && k !== "_id" && k !== "coverUrl")
  if (entries.length === 0) return
  const sets = entries.map(([k]) => `${k} = ?`).join(", ")
  const values = entries.map(([k, v]) => (v === null ? null : JSON_COLUMNS.has(k) ? toJson(v) : v))
  await (await db()).prepare(`UPDATE books SET ${sets} WHERE id = ?`).bind(...values, id).run()
}

// ── Reads ────────────────────────────────────────────────────────────────────

export const allBooksFor = async (userId: string): Promise<Book[]> => {
  const { results } = await (await db())
    .prepare("SELECT * FROM books WHERE userId = ? ORDER BY addedAt DESC")
    .bind(userId)
    .all<Row>()
  return results.map(toBook)
}

/** The user's books, optionally filtered, newest first. */
export const listBooks = async (
  userId: string,
  { ownership, readStatus }: { ownership?: Ownership; readStatus?: ReadStatus },
): Promise<Book[]> => {
  const where = ["userId = ?"]
  const binds: unknown[] = [userId]
  if (ownership) {
    where.push("ownership = ?")
    binds.push(ownership)
  }
  if (readStatus) {
    where.push("readStatus = ?")
    binds.push(readStatus)
  }
  const { results } = await (await db())
    .prepare(`SELECT * FROM books WHERE ${where.join(" AND ")} ORDER BY addedAt DESC`)
    .bind(...binds)
    .all<Row>()
  return results.map(toBook)
}

export const getBookRow = async (id: string): Promise<Book | null> => {
  const row = await (await db()).prepare("SELECT * FROM books WHERE id = ?").bind(id).first<Row>()
  return row ? toBook(row) : null
}

/** A single book, owner-checked; null if missing or someone else's. */
export const getBook = async (userId: string, id: string): Promise<Book | null> => {
  const book = await getBookRow(id)
  return book && book.userId === userId ? book : null
}

const getOwnedBook = async (userId: string, id: string): Promise<Book> => {
  const book = await getBook(userId, id)
  if (!book) throw new UserError("Book not found.")
  return book
}

/** Every user's copies of a book, by workKey (else isbn). For the anonymous
 *  community average and "friends with this book". */
export const copiesOf = async (b: { workKey?: string; isbn?: string }): Promise<Book[]> => {
  const d = await db()
  const rows: Row[] = []
  if (b.workKey) rows.push(...(await d.prepare("SELECT * FROM books WHERE workKey = ?").bind(b.workKey).all<Row>()).results)
  if (b.isbn) rows.push(...(await d.prepare("SELECT * FROM books WHERE isbn = ?").bind(b.isbn).all<Row>()).results)
  const seen = new Set<string>()
  return rows.map(toBook).filter((x) => (seen.has(x._id) ? false : (seen.add(x._id), true)))
}

/** The LibraLex community average: everyone's ratings of the same book, as an
 *  anonymous aggregate. Null when nobody has rated it. */
export const communityRating = async (args: {
  workKey?: string
  isbn?: string
}): Promise<{ average: number; count: number } | null> => {
  if (!args.workKey && !args.isbn) return null
  const copies = await copiesOf(args.workKey ? { workKey: args.workKey } : { isbn: args.isbn })
  const ratings = copies.map((b) => b.rating).filter((r): r is number => typeof r === "number")
  if (ratings.length === 0) return null
  return { average: ratings.reduce((s, r) => s + r, 0) / ratings.length, count: ratings.length }
}

// ── Edit rules (shared by the web and the MCP door) ──────────────────────────

// "Don't own" books live in History, which lists by read status — an unread one
// would show up on no list at all, so that combination is refused.
export const UNREAD_UNOWNED_MESSAGE =
  "Books you don't own live in History, so they can't be unread. Mark it reading or read, or move it to a shelf first."

/** The rules every book-update path enforces, so the web and chat can't drift:
 *  no unread "Don't own" book, text length caps, a whole-number 1–5 rating. */
export const assertValidBookEdit = (
  book: Pick<Book, "ownership" | "readStatus">,
  edit: { ownership?: Ownership; readStatus?: ReadStatus; rating?: number | null; title?: string; review?: string },
): void => {
  if ((edit.ownership ?? book.ownership) === "none" && (edit.readStatus ?? book.readStatus) === "unread") {
    throw new UserError(UNREAD_UNOWNED_MESSAGE)
  }
  assertMaxLength(edit.title, TEXT_LIMITS.title, "Title")
  assertMaxLength(edit.review, TEXT_LIMITS.review, "Review")
  const { rating } = edit
  if (rating !== undefined && rating !== null && !(Number.isInteger(rating) && rating >= 1 && rating <= 5)) {
    throw new UserError("Rating must be a whole number from 1 to 5.")
  }
}

// Date stamps for a read-status change. Starting stamps startedAt the first time,
// and again on a RE-read (read → reading). Finishing stamps finishedAt the first
// time, and again when the current read started after the last finish — so a
// re-read finished this year counts this year.
export const readStatusStamps = (
  book: Pick<Book, "readStatus" | "startedAt" | "finishedAt">,
  next: ReadStatus,
  now: number,
): Partial<Pick<Book, "startedAt" | "finishedAt">> => {
  if (next === book.readStatus) return {}
  if (next === "reading" && (!book.startedAt || book.readStatus === "read")) return { startedAt: now }
  if (next === "read") {
    const rereadInProgress =
      book.startedAt !== undefined && book.finishedAt !== undefined && book.startedAt > book.finishedAt
    if (!book.finishedAt || rereadInProgress) return { finishedAt: now }
  }
  return {}
}

// ── Add (the ONE write path for putting a book on a shelf) ──────────────────

export type AddInput = {
  title: string
  authors: string[]
  isbn?: string
  coverId?: number
  coverUrlFallback?: string
  workKey?: string
  firstPublishYear?: number
  pageCount?: number
  description?: string
  categories?: string[]
  subjects?: string[]
  averageRating?: number
  ratingsCount?: number
  ownership: Ownership
  readStatus?: ReadStatus
}

export type AddResult =
  | { status: "added"; id: string; title: string; ownership: Ownership }
  | { status: "moved"; id: string; title: string; from: Ownership; ownership: Ownership }
  | { status: "exists"; id: string; title: string; ownership: Ownership }

/** Same book already on any shelf? Prefers an exact primary-identity match. */
export const findExistingCopy = (rows: Book[], input: Pick<AddInput, "title" | "authors" | "isbn" | "workKey">): Book | undefined => {
  const key = bookKey(input)
  return rows.find((b) => bookKey(b) === key) ?? rows.find((b) => sameBook(b, input))
}

/**
 * Put a book on a shelf, deduping across ALL the user's shelves: same shelf (or
 * a downgrade off Owned) is a no-op, a different shelf moves the existing row,
 * otherwise insert. A new book is enriched after the response (`enrichLater`).
 */
export const addOrMoveBook = async (
  userId: string,
  input: AddInput,
  enrichLater: (id: string) => Promise<void>,
): Promise<AddResult> => {
  assertMaxLength(input.title, TEXT_LIMITS.title, "Title")
  const now = Date.now()
  const existing = findExistingCopy(await allBooksFor(userId), input)

  if (existing) {
    // Adding from a rec / pick never downgrades a book you own.
    const downgrade = existing.ownership === "owned" && (input.ownership === "wishlist" || input.ownership === "none")
    if (downgrade) {
      // Still honor the read-state half of "I've read it" — just not the move.
      const next = input.readStatus && input.readStatus !== "unread" ? input.readStatus : undefined
      if (next && next !== existing.readStatus) {
        await patchBook(existing._id, { readStatus: next, ...readStatusStamps(existing, next, now) })
      }
      return { status: "exists", id: existing._id, title: existing.title, ownership: existing.ownership }
    }
    if (existing.ownership === input.ownership) {
      return { status: "exists", id: existing._id, title: existing.title, ownership: input.ownership }
    }
    // Only ever advance read state on a move; "Don't own" can't be unread.
    let readStatus = input.readStatus && input.readStatus !== "unread" ? input.readStatus : existing.readStatus
    if (input.ownership === "none" && readStatus === "unread") readStatus = "read"
    await patchBook(existing._id, {
      ownership: input.ownership,
      ...(readStatus !== existing.readStatus ? { readStatus, ...readStatusStamps(existing, readStatus, now) } : {}),
    })
    return { status: "moved", id: existing._id, title: existing.title, from: existing.ownership, ownership: input.ownership }
  }

  const readStatus = input.readStatus ?? "unread"
  const id = newId()
  await (await db())
    .prepare(
      `INSERT INTO books (id, userId, title, authors, isbn, coverId, coverUrlFallback, workKey, firstPublishYear,
        pageCount, description, categories, subjects, averageRating, ratingsCount, ownership, readStatus, startedAt, addedAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      id,
      userId,
      input.title,
      toJson(normalizeAuthors(input.authors)),
      input.isbn ?? null,
      input.coverId ?? null,
      input.coverUrlFallback ?? null,
      input.workKey ?? null,
      sanitizeYear(input.firstPublishYear) ?? null,
      input.pageCount ?? null,
      input.description ?? null,
      toJson(input.categories),
      toJson(input.subjects ? normalizeSubjects(input.subjects) : null),
      input.averageRating ?? null,
      input.ratingsCount ?? null,
      input.ownership,
      readStatus,
      // "Reading" starts now. An add straight to "read" stays undated (usually a
      // back-catalog entry; stamping today would inflate "read this year").
      readStatus === "reading" ? now : null,
      now,
    )
    .run()
  await enrichLater(id)
  return { status: "added", id, title: input.title, ownership: input.ownership }
}

// ── Update / delete ─────────────────────────────────────────────────────────

export type BookPatch = {
  readStatus?: ReadStatus
  rating?: number | null // null clears
  review?: string
  ownership?: Ownership
  title?: string
  authors?: string[]
  finishedAt?: number | null // explicit finish date; null = "don't remember"
}

/** Partial update of a book's shelf relationship. Returns whether the change
 *  should refresh recommendations (finished or rated). */
export const updateBook = async (userId: string, id: string, patch: BookPatch): Promise<{ picksStale: boolean }> => {
  const book = await getOwnedBook(userId, id)
  const now = Date.now()
  assertValidBookEdit(book, patch)

  const updates: Partial<Record<keyof Book, unknown>> = {
    readStatus: patch.readStatus,
    review: patch.review,
    ownership: patch.ownership,
    title: patch.title,
    authors: patch.authors !== undefined ? normalizeAuthors(patch.authors) : undefined,
    rating: patch.rating, // null clears
  }
  const stamps = patch.readStatus ? readStatusStamps(book, patch.readStatus, now) : {}
  if (stamps.startedAt !== undefined) updates.startedAt = stamps.startedAt
  // An explicit finish date wins (null clears); else flipping to "read" stamps now.
  if (patch.finishedAt !== undefined) updates.finishedAt = patch.finishedAt
  else if (stamps.finishedAt !== undefined) updates.finishedAt = stamps.finishedAt
  await patchBook(id, updates)

  const finished = patch.readStatus === "read" && book.readStatus !== "read"
  const rated = patch.rating !== undefined && (patch.rating ?? undefined) !== book.rating
  return { picksStale: finished || rated }
}

/** Clear finishedAt on every read book (Settings → reading-history maintenance). */
export const undateReadBooks = async (userId: string): Promise<{ cleared: number }> => {
  const res = await (await db())
    .prepare("UPDATE books SET finishedAt = NULL WHERE userId = ? AND readStatus = 'read' AND finishedAt IS NOT NULL")
    .bind(userId)
    .run()
  return { cleared: res.meta.changes ?? 0 }
}

/** Remove a book entirely, and its uploaded cover. */
export const deleteBook = async (userId: string, id: string): Promise<void> => {
  const book = await getOwnedBook(userId, id)
  await (await db()).prepare("DELETE FROM books WHERE id = ?").bind(id).run()
  if (book.coverKey) await (await covers()).delete(book.coverKey)
}

// ── Uploaded covers (R2) ─────────────────────────────────────────────────────

const MAX_COVER_BYTES = 5 * 1024 * 1024
const COVER_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif", "image/avif"])

/** Store an uploaded image as the book's cover, replacing (and deleting) any previous one. */
export const setBookCover = async (userId: string, id: string, file: File): Promise<{ coverUrl: string }> => {
  const book = await getOwnedBook(userId, id)
  if (!COVER_TYPES.has(file.type)) throw new UserError("That file isn't an image we can use (JPEG, PNG, WebP, GIF or AVIF).")
  if (file.size > MAX_COVER_BYTES) throw new UserError("That image is over 5 MB.")
  const key = `covers/${id}/${newId()}`
  const bucket = await covers()
  await bucket.put(key, await file.arrayBuffer(), { httpMetadata: { contentType: file.type } })
  await patchBook(id, { coverKey: key })
  if (book.coverKey) await bucket.delete(book.coverKey)
  return { coverUrl: coverUrlFor(key)! }
}

/** Drop the uploaded cover and revert to the auto-fetched one. */
export const removeBookCover = async (userId: string, id: string): Promise<void> => {
  const book = await getOwnedBook(userId, id)
  if (!book.coverKey) return
  await patchBook(id, { coverKey: null })
  await (await covers()).delete(book.coverKey)
}

// ── Enrichment (catalog details; no embeddings since v0.63) ─────────────────

/**
 * Enrich one book from Google Books (then Open Library) and patch it in, never
 * blanking a populated field. Authors and year only fill gaps (Google returns
 * edition data); descriptions, subjects, cover and ratings refresh. `refresh` is
 * the book page's explicit Re-fetch, which may offer a title/author correction.
 */
export const enrichBookById = async (
  id: string,
  refresh = false,
): Promise<{ matched: boolean; correction: CatalogCorrection | null }> => {
  const book = await getBookRow(id)
  if (!book) return { matched: false, correction: null }
  const enriched = await enrichBook(
    {
      title: book.title,
      authors: book.authors,
      isbn: book.isbn,
      coverUrlFallback: book.coverUrlFallback,
      workKey: book.workKey,
      firstPublishYear: book.firstPublishYear,
      pageCount: book.pageCount,
      description: book.description,
      categories: book.categories,
      subjects: book.subjects,
    },
    { refresh },
  ).catch((err: unknown) => {
    console.error("enrich failed", id, err)
    return null
  })
  if (!enriched) return { matched: false, correction: null }

  const current = await getBookRow(id)
  if (!current) return { matched: enriched.matched, correction: null } // deleted meanwhile
  await patchBook(id, {
    authors: current.authors.length ? undefined : normalizeAuthors(enriched.authors),
    isbn: current.isbn ? undefined : enriched.isbn,
    coverUrlFallback: enriched.coverUrlFallback,
    workKey: current.workKey ? undefined : enriched.workKey,
    firstPublishYear: current.firstPublishYear ? undefined : sanitizeYear(enriched.firstPublishYear),
    pageCount: enriched.pageCount,
    description: enriched.description,
    categories: enriched.categories,
    subjects: enriched.subjects?.length ? normalizeSubjects(enriched.subjects) : undefined,
    averageRating: enriched.averageRating,
    ratingsCount: enriched.ratingsCount,
  })
  const correction =
    refresh && enriched.isbnMatch
      ? catalogCorrection(book, enriched.isbnMatch, { isComic: enriched.isbnMatch.isComic })
      : null
  return { matched: enriched.matched, correction }
}

/** The book page's Re-fetch: enrich now, report whether anything changed. */
export const refetchMetadata = async (
  userId: string,
  id: string,
): Promise<{ updated: boolean; matched: boolean; correction: CatalogCorrection | null }> => {
  const before = await getOwnedBook(userId, id)
  const { matched, correction } = await enrichBookById(id, true)
  const after = await getBookRow(id)
  const snapshot = (b: Book | null): string =>
    JSON.stringify(
      b && [b.authors, b.isbn, b.coverUrlFallback, b.workKey, b.firstPublishYear, b.pageCount, b.description, b.categories, b.subjects, b.averageRating, b.ratingsCount],
    )
  return { updated: snapshot(before) !== snapshot(after), matched, correction }
}

/**
 * Monthly: re-enrich books still missing a description (new releases' catalog
 * data arrives months later). Pages through D1 in small batches, one book at a
 * time, so it's polite to Google's quota and stays inside a cron's time limit.
 */
export const retryMissingDetails = async (maxBooks = 200): Promise<{ processed: number }> => {
  const d = await db()
  let processed = 0
  let after = ""
  while (processed < maxBooks) {
    const { results } = await d
      .prepare("SELECT id FROM books WHERE description IS NULL AND id > ? ORDER BY id LIMIT 25")
      .bind(after)
      .all<{ id: string }>()
    if (results.length === 0) break
    for (const { id } of results) {
      await enrichBookById(id)
      processed++
    }
    after = results[results.length - 1].id
  }
  return { processed }
}
