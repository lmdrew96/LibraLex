import { internalAction, internalMutation, internalQuery } from "./_generated/server"
import type { MutationCtx } from "./_generated/server"
import { internal } from "./_generated/api"
import { ConvexError, v } from "convex/values"
import type { Doc, Id } from "./_generated/dataModel"
import { bookKey, sameBook } from "../lib/core/bookIdentity"
import { enrichBook } from "../lib/core/enrich"
import { embedBookWithRetry } from "./embed"
import { normalizeAuthors, normalizeSubjects, sanitizeYear } from "../lib/core/normalize"
import { embeddingFor, hasEmbedding, saveEmbedding } from "./bookEmbeddings"
import { countTowardTaste } from "./tasteVector"
import { catalogCorrection, type CatalogCorrection } from "../lib/core/catalogCorrection"
import { assertMaxLength, TEXT_LIMITS } from "./util"

// The ONE write path for putting a book on someone's shelf — used by the web
// (books.addBook), accepting a rec (recs.addRecToShelf) and the MCP door
// (mcpData.addBookForUser), so every surface dedupes and enriches identically:
//
//  1. Dedupe across ALL the user's shelves. Same shelf, or a downgrade off
//     Owned → no-op ("exists"); different shelf → move the
//     existing row ("moved"); otherwise insert ("added").
//  2. A newly added book schedules server-side enrich + embed (enrichBookById),
//     so no add path can leave a bare, unembedded row — and embeddings are never
//     accepted from the client.

// "library" (the retired loans shelf) can still be on a legacy row until
// migrations:libraryToNone runs, but nothing new is ever written there.
type StoredOwnership = Doc<"books">["ownership"]
type Ownership = Exclude<StoredOwnership, "library">
type ReadStatus = Doc<"books">["readStatus"]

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
  | { status: "added"; id: Id<"books">; title: string; ownership: Ownership }
  | { status: "moved"; id: Id<"books">; title: string; from: StoredOwnership; ownership: Ownership }
  | { status: "exists"; id: Id<"books">; title: string; ownership: StoredOwnership }

// Same book already on any shelf? The app-wide rule (convex/bookIdentity.ts),
// preferring an exact primary-identity match when several rows qualify.
export const findExistingCopy = (
  rows: Doc<"books">[],
  input: Pick<AddInput, "title" | "authors" | "isbn" | "workKey">,
): Doc<"books"> | undefined => {
  const key = bookKey(input)
  return rows.find((b) => bookKey(b) === key) ?? rows.find((b) => sameBook(b, input))
}

export const addOrMoveBook = async (
  ctx: MutationCtx,
  userId: string,
  input: AddInput,
): Promise<AddResult> => {
  assertMaxLength(input.title, TEXT_LIMITS.title, "Title")
  const now = Date.now()
  const rows = await ctx.db
    .query("books")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .collect()
  const existing = findExistingCopy(rows, input)

  if (existing) {
    // Adding from a rec / friend / discover card never downgrades: a book you
    // own stays put rather than being moved to the wishlist or history. Moving
    // it on purpose is the book page's job.
    const downgrade =
      existing.ownership === "owned" && (input.ownership === "wishlist" || input.ownership === "none")
    if (downgrade) {
      // Still honor the read-state half of "I've read it" — just not the move.
      const next = input.readStatus && input.readStatus !== "unread" ? input.readStatus : undefined
      if (next && next !== existing.readStatus) {
        await ctx.db.patch(existing._id, { readStatus: next, ...readStatusStamps(existing, next, now) })
        await rollTasteOnStart(ctx, existing, next)
      }
      return { status: "exists", id: existing._id, title: existing.title, ownership: existing.ownership }
    }
    if (existing.ownership === input.ownership) {
      return { status: "exists", id: existing._id, title: existing.title, ownership: input.ownership }
    }

    const updates: Partial<Doc<"books">> = { ownership: input.ownership }
    // Only ever advance read state on a move — re-adding a book you've read as
    // "owned" (default unread) must not wipe your read history.
    let readStatus =
      input.readStatus && input.readStatus !== "unread" ? input.readStatus : existing.readStatus
    // "Don't own" books live in History by read status; unread would vanish.
    if (input.ownership === "none" && readStatus === "unread") readStatus = "read"
    if (readStatus !== existing.readStatus) {
      updates.readStatus = readStatus
      Object.assign(updates, readStatusStamps(existing, readStatus, now))
    }
    // Clear any loan fields left on a legacy library row.
    updates.checkoutDate = undefined
    updates.dueDate = undefined
    updates.returned = undefined
    updates.libraryName = undefined
    await ctx.db.patch(existing._id, updates)
    await rollTasteOnStart(ctx, existing, readStatus)
    return {
      status: "moved",
      id: existing._id,
      title: existing.title,
      from: existing.ownership,
      ownership: input.ownership,
    }
  }

  const readStatus = input.readStatus ?? "unread"
  const base = {
    userId,
    title: input.title,
    // Normalize on write — source-agnostic cleanup (see convex/normalize.ts).
    authors: normalizeAuthors(input.authors),
    isbn: input.isbn,
    coverId: input.coverId,
    coverUrlFallback: input.coverUrlFallback,
    workKey: input.workKey,
    firstPublishYear: sanitizeYear(input.firstPublishYear),
    pageCount: input.pageCount,
    description: input.description,
    categories: input.categories,
    subjects: input.subjects ? normalizeSubjects(input.subjects) : undefined,
    averageRating: input.averageRating,
    ratingsCount: input.ratingsCount,
    ownership: input.ownership,
    readStatus,
    // "Reading" starts now. An add straight to "read" stays undated on purpose:
    // it's usually a back-catalog entry, and stamping today would inflate
    // "read this year" (the user can date it from the book page).
    startedAt: readStatus === "reading" ? now : undefined,
    addedAt: now,
  }
  const id = await ctx.db.insert("books", base)

  await ctx.scheduler.runAfter(0, internal.shelfAdd.enrichBookById, { id })
  return { status: "added", id, title: input.title, ownership: input.ownership }
}

// ── Server-side enrich + embed ──────────────────────────────────────────────

export const _getBook = internalQuery({
  args: { id: v.id("books") },
  handler: async (ctx, { id }): Promise<(Doc<"books"> & { hasEmbedding: boolean }) | null> => {
    const book = await ctx.db.get(id)
    return book ? { ...book, hasEmbedding: await hasEmbedding(ctx, id) } : null
  },
})

// Patch enrichment in, never blanking a populated field (flaky fetches return
// empty), and roll the taste vector if this is a read/reading book's first vector.
// Authors and year only FILL GAPS: Google returns edition data (Wuthering Heights
// "2003", illustrators added as co-authors), so a saved value always wins.
// Descriptions, subjects, cover and ratings still refresh.
export const _applyServerEnrichment = internalMutation({
  args: {
    id: v.id("books"),
    authors: v.array(v.string()),
    isbn: v.optional(v.string()),
    coverUrlFallback: v.optional(v.string()),
    workKey: v.optional(v.string()),
    firstPublishYear: v.optional(v.number()),
    pageCount: v.optional(v.number()),
    description: v.optional(v.string()),
    categories: v.optional(v.array(v.string())),
    subjects: v.optional(v.array(v.string())),
    averageRating: v.optional(v.number()),
    ratingsCount: v.optional(v.number()),
    embedding: v.optional(v.array(v.float64())),
  },
  handler: async (ctx, args) => {
    const book = await ctx.db.get(args.id)
    if (!book) return // deleted while enrichment was in flight
    await ctx.db.patch(args.id, {
      authors: book.authors.length ? book.authors : normalizeAuthors(args.authors),
      isbn: book.isbn ?? args.isbn,
      coverUrlFallback: args.coverUrlFallback ?? book.coverUrlFallback,
      workKey: book.workKey ?? args.workKey,
      firstPublishYear: book.firstPublishYear ?? sanitizeYear(args.firstPublishYear),
      pageCount: args.pageCount ?? book.pageCount,
      description: args.description ?? book.description,
      categories: args.categories ?? book.categories,
      subjects: args.subjects?.length ? normalizeSubjects(args.subjects) : book.subjects,
      averageRating: args.averageRating ?? book.averageRating,
      ratingsCount: args.ratingsCount ?? book.ratingsCount,
    })
    if (args.embedding) await saveEmbedding(ctx, book, args.embedding)
  },
})

// Enrich (Google Books) and embed (Gemini) one book, then patch it in. Scheduled
// by addOrMoveBook for every new row; also run by the re-fetch action and the
// embed-backfill cron. Best-effort: a failed lookup leaves the row as it was.
export const enrichBookById = internalAction({
  args: { id: v.id("books"), refresh: v.optional(v.boolean()) },
  handler: async (
    ctx,
    { id, refresh },
  ): Promise<{ embedFailed: boolean; matched: boolean; correction: CatalogCorrection | null }> => {
    const book = await ctx.runQuery(internal.shelfAdd._getBook, { id })
    if (!book) return { embedFailed: false, matched: false, correction: null }
    const enriched = await enrichBook({
      title: book.title,
      authors: book.authors,
      isbn: book.isbn,
      coverUrlFallback: book.coverUrlFallback,
      workKey: book.workKey,
      firstPublishYear: book.firstPublishYear,
      pageCount: book.pageCount,
      // Saved details count as "already have" — Open Library only fills real
      // gaps and never replaces Google data on a day Google is unreachable.
      description: book.description,
      categories: book.categories,
      subjects: book.subjects,
    }, { refresh }).catch(() => null)
    const description = enriched?.description ?? book.description
    const subjects = enriched?.subjects ?? book.subjects
    // Description is the dominant embedding input (convex/embed.ts), so a book
    // embedded before its description arrived (Open Library fallback, the monthly
    // retry, a re-fetch) is re-embedded once it has one. The taste vector keeps
    // the old vector's contribution — it never retracts (convex/tasteVector.ts).
    const descriptionArrived = !book.description && Boolean(description)
    const embedding = book.hasEmbedding && !descriptionArrived
      ? undefined
      : ((await embedBookWithRetry({
          title: book.title,
          authors: enriched?.authors ?? book.authors,
          description,
          subjects,
        })) ?? undefined)
    const embedFailed = !book.hasEmbedding && !embedding
    const matched = enriched?.matched ?? false
    // Only an explicit re-fetch offers a title/author correction; add-time and
    // background enrichment never ask.
    const correction =
      refresh && enriched?.isbnMatch
        ? catalogCorrection(book, enriched.isbnMatch, { isComic: enriched.isbnMatch.isComic })
        : null
    if (!enriched && !embedding) return { embedFailed, matched, correction }
    await ctx.runMutation(internal.shelfAdd._applyServerEnrichment, {
      id,
      authors: enriched?.authors ?? book.authors,
      isbn: enriched?.isbn,
      coverUrlFallback: enriched?.coverUrlFallback,
      workKey: enriched?.workKey,
      firstPublishYear: enriched?.firstPublishYear,
      pageCount: enriched?.pageCount,
      description: enriched?.description,
      categories: enriched?.categories,
      subjects: enriched?.subjects,
      averageRating: enriched?.averageRating,
      ratingsCount: enriched?.ratingsCount,
      embedding,
    })
    return { embedFailed, matched, correction }
  },
})

// ── Scheduled embed backfill (convex/crons.ts) ──────────────────────────────

// One page of the books table, reduced to the ids that still lack an embedding.
// Paged (not .collect()) so the scan stays far under the per-query read limit.
export const _missingEmbeddingPage = internalQuery({
  args: { cursor: v.union(v.string(), v.null()) },
  handler: async (ctx, { cursor }) => {
    const page = await ctx.db.query("books").paginate({ cursor, numItems: 100 })
    const missing: Id<"books">[] = []
    for (const b of page.page) if (!(await hasEmbedding(ctx, b._id))) missing.push(b._id)
    return {
      ids: missing,
      cursor: page.continueCursor,
      isDone: page.isDone,
    }
  },
})

// Safety net behind the add-time enrichment: finds up to `limit` unembedded books
// (a failed Gemini call, rows from before server-side enrichment) and runs the
// same enrich + embed on each. Small batches, so a run never nears the action
// time limit; anything left over is picked up next run.
export const embedMissing = internalAction({
  args: { limit: v.optional(v.number()) },
  handler: async (ctx, { limit = 25 }): Promise<{ processed: number }> => {
    const ids: Id<"books">[] = []
    let cursor: string | null = null
    while (ids.length < limit) {
      const page: { ids: Id<"books">[]; cursor: string; isDone: boolean } = await ctx.runQuery(
        internal.shelfAdd._missingEmbeddingPage,
        { cursor },
      )
      ids.push(...page.ids)
      if (page.isDone) break
      cursor = page.cursor
    }
    const batch = ids.slice(0, limit)
    let processed = 0
    for (const id of batch) {
      const { embedFailed } = await ctx.runAction(internal.shelfAdd.enrichBookById, { id })
      processed++
      // One failed embed usually means Gemini itself is down (bad key, outage) —
      // stop instead of re-enriching the rest of the batch for nothing.
      if (embedFailed) {
        console.warn("embedMissing: embedding failed — stopping this run early")
        break
      }
    }
    return { processed }
  },
})

// ── Monthly retry for books still missing details (convex/crons.ts) ─────────

// Spacing between scheduled re-enrichments: keeps catalog requests sequential-ish
// (polite to Google's quota and Open Library) without one long-running action.
const RETRY_SPACING_MS = 10_000

// New releases often have no description anywhere at first; catalogs catch up
// over the following months. Re-runs enrich (Google, then Open Library) on every
// book still missing one. Each book is its own scheduled action, so a slow or
// down catalog can't push one run past the action time limit, and the next page
// is scheduled before any book runs, so nothing stalls the scan. Nothing is
// blanked: enrichment only fills gaps (_applyServerEnrichment).
export const retryMissingDetails = internalMutation({
  args: { cursor: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, { cursor = null }): Promise<{ scheduled: number }> => {
    const page = await ctx.db.query("books").paginate({ cursor, numItems: 50 })
    const ids = page.page.filter((b) => !b.description).map((b) => b._id)
    for (const [i, id] of ids.entries()) {
      await ctx.scheduler.runAfter(i * RETRY_SPACING_MS, internal.shelfAdd.enrichBookById, { id })
    }
    if (!page.isDone) {
      await ctx.scheduler.runAfter(ids.length * RETRY_SPACING_MS, internal.shelfAdd.retryMissingDetails, {
        cursor: page.continueCursor,
      })
    }
    return { scheduled: ids.length }
  },
})

// ── Read-status transitions (shared by books.updateBook + the MCP door) ─────

// "Don't own" books live in History, which lists by read status — an unread one
// would show up on no list at all, so that combination is refused.
export const UNREAD_UNOWNED_MESSAGE =
  "Books you don't own live in History, so they can't be unread. Mark it reading or read, or move it to a shelf first."

/** The edit rules every book-update path enforces (books.updateBook and the MCP
 *  door's setReadingStatusForUser), so the web and chat can't drift apart:
 *  no unread "Don't own" book, text length caps, and a whole-number 1–5 rating.
 *  Fields left undefined keep the book's current value. */
export const assertValidBookEdit = (
  book: Pick<Doc<"books">, "ownership" | "readStatus">,
  edit: {
    ownership?: StoredOwnership
    readStatus?: ReadStatus
    rating?: number | null
    title?: string
    review?: string
  },
): void => {
  if ((edit.ownership ?? book.ownership) === "none" && (edit.readStatus ?? book.readStatus) === "unread") {
    throw new ConvexError(UNREAD_UNOWNED_MESSAGE)
  }
  assertMaxLength(edit.title, TEXT_LIMITS.title, "Title")
  assertMaxLength(edit.review, TEXT_LIMITS.review, "Review")
  const { rating } = edit
  if (rating !== undefined && rating !== null && !(Number.isInteger(rating) && rating >= 1 && rating <= 5)) {
    throw new ConvexError("Rating must be a whole number from 1 to 5.")
  }
}

// Date stamps for a read-status change. Starting a book stamps startedAt the
// first time, and again on a RE-read (read → reading). Finishing stamps finishedAt
// the first time, and again when the current read started after the last finish
// — so a re-read finished this year counts this year. The previous finish date
// stays until then, so abandoning a re-read doesn't erase last year's read.
export const readStatusStamps = (
  book: Pick<Doc<"books">, "readStatus" | "startedAt" | "finishedAt">,
  next: ReadStatus,
  now: number,
): Partial<Pick<Doc<"books">, "startedAt" | "finishedAt">> => {
  if (next === book.readStatus) return {}
  if (next === "reading" && (!book.startedAt || book.readStatus === "read")) {
    return { startedAt: now }
  }
  if (next === "read") {
    const rereadInProgress =
      book.startedAt !== undefined &&
      book.finishedAt !== undefined &&
      book.startedAt > book.finishedAt
    if (!book.finishedAt || rereadInProgress) return { finishedAt: now }
  }
  return {}
}

// Roll a book into the taste vector the first time it becomes read/reading
// (see convex/tasteVector.ts). No-op until the book has an embedding —
// _applyServerEnrichment covers the embedding-arrives-later case.
export const rollTasteOnStart = async (
  ctx: MutationCtx,
  book: Doc<"books">,
  next: ReadStatus,
): Promise<void> => {
  const was = book.readStatus === "read" || book.readStatus === "reading"
  const now = next === "read" || next === "reading"
  if (was || !now) return
  const vec = await embeddingFor(ctx, book._id)
  if (vec) await countTowardTaste(ctx, book, vec.embedding)
}
