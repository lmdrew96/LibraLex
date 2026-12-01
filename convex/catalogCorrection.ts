import { normalizeAuthors } from "./normalize"

// Re-fetch never overwrites a saved title or author list on its own: catalogs mix
// languages and editions (Google lists illustrators as co-authors, a Greek-script
// author for an English translation). Instead, when an ISBN-exact match disagrees
// with what's saved, the book page offers the catalog's version and the reader
// confirms. This decides what, if anything, is worth offering.

export type CatalogCorrection = { title?: string; authors?: string[] }

// Mostly Latin script (counting letters only). A non-Latin catalog value never
// replaces a Latin saved one — the Odyssey saved as "Homer" must not be offered
// "Ὅμηρος" — but a Latin catalog value may replace a non-Latin one.
const isLatin = (s: string): boolean => {
  const letters = s.match(/\p{L}/gu) ?? []
  if (letters.length === 0) return true
  const latin = letters.filter((c) => /\p{Script=Latin}/u.test(c)).length
  return latin / letters.length >= 0.5
}

const norm = (s: string): string =>
  s
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()

const sameAuthors = (a: string[], b: string[]): boolean => {
  const key = (list: string[]): string => normalizeAuthors(list).map(norm).sort().join("|")
  return key(a) === key(b)
}

// A catalog title that only adds or drops a subtitle ("Genome" vs "Genome: The
// Autobiography of a Species") is the same title — not worth a prompt.
const sameTitle = (saved: string, catalog: string): boolean => {
  const s = norm(saved)
  const c = norm(catalog)
  return s === c || c.startsWith(`${s} `) || s.startsWith(`${c} `)
}

/** What the catalog's ISBN match would change, or null when nothing is worth
 *  offering. `isComic` suppresses author offers (Google drops comic artists). */
export const catalogCorrection = (
  saved: { title: string; authors: string[] },
  catalog: { title: string; authors: string[] },
  opts: { isComic?: boolean } = {},
): CatalogCorrection | null => {
  const out: CatalogCorrection = {}

  const title = catalog.title.trim()
  if (title && !sameTitle(saved.title, title) && (isLatin(title) || !isLatin(saved.title))) {
    out.title = title
  }

  const authors = normalizeAuthors(catalog.authors)
  const latinOk = authors.every(isLatin) || !saved.authors.every(isLatin)
  if (!opts.isComic && authors.length > 0 && !sameAuthors(saved.authors, authors) && latinOk) {
    out.authors = authors
  }

  return out.title || out.authors ? out : null
}
