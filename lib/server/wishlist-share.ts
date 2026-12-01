import "server-only"
import { groupEditions } from "@/lib/collapse-editions"
import { listBooks } from "./books"
import { db } from "./db"
import { UserError } from "./errors"

// The public wishlist link (/w/<token>): anyone with it can see the owner's
// wishlist and claim a book as a gift, no account needed. The token is the whole
// permission, so it's long and random, and turning sharing off NULLs it.
// Claims are hidden from the owner so gifts stay a surprise.

const TOKEN_PREFIX = "wish_"

const randomB64Url = (bytes: number): string =>
  Buffer.from(crypto.getRandomValues(new Uint8Array(bytes))).toString("base64url")

// ── Owner side (behind /api/rpc) ─────────────────────────────────────────────

export const getShareToken = async (userId: string): Promise<string | null> => {
  const row = await (await db())
    .prepare("SELECT wishlistShareToken FROM users WHERE userId = ?")
    .bind(userId)
    .first<{ wishlistShareToken: string | null }>()
  return row?.wishlistShareToken ?? null
}

/** Mint (or replace) the share link. Replacing breaks the old URL. */
export const generateShareToken = async (userId: string): Promise<string> => {
  const token = `${TOKEN_PREFIX}${randomB64Url(24)}`
  const res = await (await db())
    .prepare("UPDATE users SET wishlistShareToken = ? WHERE userId = ?")
    .bind(token, userId)
    .run()
  if (res.meta.changes === 0) throw new UserError("Profile isn't ready yet — reload and try again.")
  return token
}

/** Stop sharing. Existing claims stay, so re-sharing doesn't lose them. */
export const revokeShareToken = async (userId: string): Promise<void> => {
  await (await db()).prepare("UPDATE users SET wishlistShareToken = NULL WHERE userId = ?").bind(userId).run()
}

// ── Public side (the /w/<token> page and its claim route) ────────────────────

export type SharedWishlistBook = {
  id: string // the edition group's representative copy; claims attach to it
  title: string
  authors: string[]
  isbn?: string
  coverUrl?: string
  coverUrlFallback?: string
  claimed: boolean
}

export type SharedWishlist = {
  ownerName: string
  /** The owner is looking at their own link: claims are left out entirely. */
  isOwner: boolean
  books: SharedWishlistBook[]
}

const ownerForToken = async (token: string): Promise<{ userId: string; displayName: string } | null> => {
  if (!token.startsWith(TOKEN_PREFIX)) return null
  return (await db())
    .prepare("SELECT userId, displayName FROM users WHERE wishlistShareToken = ?")
    .bind(token)
    .first<{ userId: string; displayName: string }>()
}

const requireOwner = async (token: string): Promise<{ userId: string; displayName: string }> => {
  const owner = await ownerForToken(token)
  if (!owner) throw new UserError("This wishlist link isn't active anymore.")
  return owner
}

const claimedBookIds = async (ownerId: string): Promise<Set<string>> => {
  const { results } = await (await db())
    .prepare("SELECT c.bookId FROM wishlistClaims c JOIN books b ON b.id = c.bookId WHERE b.userId = ?")
    .bind(ownerId)
    .all<{ bookId: string }>()
  return new Set(results.map((r) => r.bookId))
}

// Same one-card-per-book grouping as the owner's Wishlist view, so a claim
// covers every edition of the book.
const wishlistGroups = async (ownerId: string) => groupEditions(await listBooks(ownerId, { ownership: "wishlist" }))

/** The page's data; null when the link is unknown or turned off. */
export const getSharedWishlist = async (token: string, viewerId: string | null): Promise<SharedWishlist | null> => {
  const owner = await ownerForToken(token)
  if (!owner) return null
  const isOwner = viewerId === owner.userId
  const claimed = isOwner ? new Set<string>() : await claimedBookIds(owner.userId)
  const groups = await wishlistGroups(owner.userId)
  return {
    ownerName: owner.displayName,
    isOwner,
    books: groups.map((copies) => {
      const b = copies[0]
      return {
        id: b._id,
        title: b.title,
        authors: b.authors,
        isbn: b.isbn,
        coverUrl: b.coverUrl,
        coverUrlFallback: b.coverUrlFallback,
        claimed: copies.some((c) => claimed.has(c._id)),
      }
    }),
  }
}

/** Claim a book as a gift. The returned secret is the claimer's undo key. */
export const claimBook = async (token: string, bookId: string): Promise<{ secret: string }> => {
  const owner = await requireOwner(token)
  const group = (await wishlistGroups(owner.userId)).find((copies) => copies.some((c) => c._id === bookId))
  if (!group) throw new UserError("That book isn't on this wishlist anymore.")
  const claimed = await claimedBookIds(owner.userId)
  if (group.some((c) => claimed.has(c._id))) throw new UserError("Someone's already getting this one.")

  const secret = randomB64Url(18)
  // The PRIMARY KEY on bookId settles a race between two visitors.
  const res = await (await db())
    .prepare("INSERT OR IGNORE INTO wishlistClaims (bookId, secret, createdAt) VALUES (?, ?, ?)")
    .bind(group[0]._id, secret, Date.now())
    .run()
  if (res.meta.changes === 0) throw new UserError("Someone's already getting this one.")
  return { secret }
}

/** Undo a claim — only with the secret the claimer's browser was given. */
export const unclaimBook = async (token: string, secret: string): Promise<void> => {
  const owner = await requireOwner(token)
  await (await db())
    .prepare("DELETE FROM wishlistClaims WHERE secret = ? AND bookId IN (SELECT id FROM books WHERE userId = ?)")
    .bind(secret, owner.userId)
    .run()
}
