// Shared front-end types. The canonical stored-book shape is lib/server/books.ts
// `Book` (what the API returns). These types cover the pre-save search payload
// and the small string unions reused across the UI.

import type { Book } from "@/lib/server/books"

export type { Ownership, ReadStatus } from "@/lib/server/books"
import type { Ownership, ReadStatus } from "@/lib/server/books"

/** A stored book as the API returns it, with `coverUrl` resolved for an
 *  uploaded cover, so a custom cover shows everywhere consistently. */
export type BookWithCover = Book

/** A normalized result from the book search service (`/api/search`). */
export type BookSearchResult = {
  title: string
  authors: string[]
  isbn?: string
  coverId?: number
  coverUrlFallback?: string
  firstPublishYear?: number
  pageCount?: number
  workKey?: string
}

/** A fully enriched, cacheable book record — search-result fields plus the merged
 *  enrichment (`description`, `categories`, `subjects`) the enrich-once pipeline
 *  (`lib/core/enrich.ts`, run server-side by `lib/server/books.ts`) writes to D1 so the detail view renders
 *  with no external calls. Defined in the engine, re-exported here for the UI. */
export type { EnrichedBook } from "@/lib/core/enrich"

export const OWNERSHIP_LABELS: Record<Ownership, string> = {
  owned: "Owned",
  wishlist: "Wishlist",
  none: "Don't own",
}

export const READ_STATUS_LABELS: Record<ReadStatus, string> = {
  unread: "Unread",
  reading: "Reading",
  read: "Read",
}

/** Enriched reference data for a book — summary + subjects. Fetched on demand
 *  from `/api/book-info` (Google Books); never stored. */
export type BookInfo = {
  description?: string
  subjects: string[]
}
