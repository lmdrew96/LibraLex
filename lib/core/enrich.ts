import { normalizeAuthors, normalizeSubjects, sanitizeYear } from "./normalize"
import {
  fetchCoverByTitle,
  fetchTitleMatchWith,
  fetchVolumeByIsbn,
  fetchVolumeByTitleAuthor,
} from "./googleBooks"
import { fetchOpenLibraryDetails } from "./openLibrary"

/** A fully enriched, cacheable book record — search-result fields plus the merged
 *  enrichment (description/categories/subjects) written to Convex so the detail
 *  view renders with no external calls. Defined here (the engine) and re-exported
 *  from lib/types for the frontend; self-contained so this module imports nothing
 *  outside convex/ (keeps the Convex bundler happy). */
export type EnrichedBook = {
  title: string
  authors: string[]
  isbn?: string
  coverId?: number // DEPRECATED — legacy Open Library cover_i; never written here
  coverUrlFallback?: string
  firstPublishYear?: number
  pageCount?: number
  workKey?: string
  description?: string
  categories?: string[]
  subjects?: string[]
  averageRating?: number // Google Books community average (0–5)
  ratingsCount?: number // number of Google Books ratings behind that average
  embedding?: number[] // Gemini vector (see convex/embed.ts) — not set by enrichBook itself
}

// The enrich-once engine. A single Google Books ISBN lookup supplies everything —
// biblio, cover, description, categories — normalized into one record. Runs
// server-side (convex/shelfAdd.ts enrichBookById — on add and on re-fetch) so the result can be
// cached on the Convex book record — after which the detail view needs zero
// external calls. The Convex backfill reuses enrichBook directly.

// Google Books lists only the writer for comics/graphic novels (drops the
// artist), so author overwrite is suppressed for these — see enrichBook.
const isComicCategory = (categories: string[]): boolean =>
  categories.some((c) => /comics|graphic novel|manga/i.test(c))

// The first non-empty value wins, in order. `undefined`/empty arrays are skipped.
const firstOf = <T>(...vals: (T | undefined)[]): T | undefined =>
  vals.find((v) => v !== undefined && !(Array.isArray(v) && v.length === 0))

/**
 * Enrich a picked candidate into a complete, normalized, cacheable record.
 * `candidate` carries whatever the search/scan already knew (title, isbn,
 * workKey, and provisional authors/year/cover); this fills the gaps with a
 * Google Books ISBN lookup. Pure-degrades: with no ISBN it just normalizes and
 * returns the candidate, so manual adds still work.
 */
// `refresh` is the book page's explicit Re-fetch: the matched volume's cover
// replaces the stored one (so a wrong cover can be fixed). `matched` says whether
// either catalog recognized the book at all, for the re-fetch toast.
export const enrichBook = async (
  candidate: EnrichedBook,
  opts: { refresh?: boolean } = {},
): Promise<EnrichedBook & { matched: boolean; isbnMatch?: { title: string; authors: string[]; isComic: boolean } }> => {
  const isbn = candidate.isbn
  // ISBN-exact first; without an ISBN (or when it misses — a mismatched/unindexed
  // edition code), fall back to a title+author search. Without this, any book
  // that was catalogued pre-Google-Books-migration (matched by title/author, no
  // ISBN stored) can never get a cover or other enrichment.
  const byIsbn = isbn ? await fetchVolumeByIsbn(isbn) : null
  const gb =
    byIsbn ??
    (await fetchVolumeByTitleAuthor(candidate.title, candidate.authors[0], { langRestrict: "en" }))

  // Authors: GB wins for prose; for comics GB drops the artist, so keep whatever
  // the candidate already carried. Always run the normalizer.
  const gbAuthors =
    gb && !isComicCategory(gb.categories) && gb.authors.length > 0 ? gb.authors : undefined
  const authors = normalizeAuthors(firstOf(gbAuthors, candidate.authors) ?? candidate.authors ?? [])

  // Same for the description: a foreign edition's description is blanked by
  // mapVolume (English-only), which would leave the book with none at all — so
  // borrow the English title match's description (and categories, if the
  // matched edition had none).
  const descVolume = gb?.description
    ? null
    : await fetchTitleMatchWith(candidate.title, candidate.authors[0], (v) => Boolean(v.description))
  const categories = gb?.categories?.length ? gb.categories : descVolume?.categories
  // The matched volume can lack a cover — typically an ISBN for a foreign/niche
  // edition Google has without an image. Then look for the same title's cover
  // separately, so an ISBN hit never blocks a cover that a title search would find.
  // Only the matched volume's own thumbnail may replace a stored cover — a loose
  // title-search cover could be another book's.
  const googleCover =
    firstOf(opts.refresh ? gb?.thumbnail : undefined, candidate.coverUrlFallback, gb?.thumbnail) ??
    (await fetchCoverByTitle(candidate.title, candidate.authors[0]))
  // A saved value (passed in on re-fetch / retry) counts as already known.
  const description = gb?.description ?? descVolume?.description ?? candidate.description

  // Open Library fills only what Google left blank (small-press, comics and new
  // releases are where Google's data is thinnest). Its subjects go to `subjects`
  // only — `categories` stays Google's BISAC tags, which the comic guard reads.
  const year = firstOf(gb?.year, candidate.firstPublishYear)
  const pageCount = firstOf(gb?.pageCount, candidate.pageCount)
  const ol =
    !description ||
    (!categories?.length && !candidate.subjects?.length) ||
    !googleCover ||
    !isbn ||
    !year ||
    !pageCount
      ? await fetchOpenLibraryDetails({ isbn, title: candidate.title, author: candidate.authors[0] })
      : null
  const subjects = categories?.length
    ? normalizeSubjects(categories)
    : candidate.subjects?.length
      ? candidate.subjects
      : ol?.subjects
        ? normalizeSubjects(ol.subjects)
        : undefined

  return {
    title: candidate.title,
    authors,
    isbn: isbn ?? ol?.isbn,
    coverUrlFallback: googleCover ?? ol?.coverUrlFallback,
    workKey: firstOf(candidate.workKey, gb?.id),
    firstPublishYear: sanitizeYear(firstOf(year, ol?.firstPublishYear)),
    pageCount: firstOf(pageCount, ol?.pageCount),
    description: description ?? ol?.description,
    categories: categories?.length ? categories : candidate.categories,
    subjects: subjects?.length ? subjects : undefined,
    averageRating: gb?.averageRating,
    ratingsCount: gb?.ratingsCount,
    matched: Boolean(gb || descVolume || ol),
    // The ISBN-exact volume's own title/authors — the only match trusted enough to
    // offer as a correction to saved ones (convex/catalogCorrection.ts).
    isbnMatch: byIsbn
      ? { title: byIsbn.title, authors: byIsbn.authors, isComic: isComicCategory(byIsbn.categories) }
      : undefined,
  }
}
