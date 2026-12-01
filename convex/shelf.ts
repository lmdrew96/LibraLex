import { query } from "./_generated/server"
import { v } from "convex/values"
import type { Doc } from "./_generated/dataModel"
import { getUserId } from "./util"
import { areFriends } from "./friends"
import { hiddenShelfSet, toPublicProfile } from "./users"

// A friend-visible book: the bibliographic fields plus the social signal
// (rating + review + where it lives). _id is kept only as a stable
// React key; it's the friend's id and not actionable by the viewer.
export type SharedBook = {
  _id: Doc<"books">["_id"]
  title: string
  authors: string[]
  coverId?: number
  coverUrlFallback?: string
  coverUrl?: string // resolved URL for the owner's uploaded cover, when set
  workKey?: string
  isbn?: string
  firstPublishYear?: number
  pageCount?: number
  subjects?: string[] // the recommender's primary signal — carried so cross-shelf recs can score a friend's books
  description?: string // stored enrichment, so opening a friend's book needs no live lookup
  ownership: Doc<"books">["ownership"]
  readStatus: Doc<"books">["readStatus"]
  rating?: number
  review?: string
  addedAt: number
}

const toSharedBook = (b: Doc<"books">): SharedBook => ({
  _id: b._id,
  title: b.title,
  authors: b.authors,
  coverId: b.coverId,
  coverUrlFallback: b.coverUrlFallback,
  workKey: b.workKey,
  isbn: b.isbn,
  firstPublishYear: b.firstPublishYear,
  pageCount: b.pageCount,
  subjects: b.subjects,
  description: b.description,
  ownership: b.ownership,
  readStatus: b.readStatus,
  rating: b.rating,
  review: b.review,
  addedAt: b.addedAt,
})

// A friend's shelf — gated on an accepted friendship. Returns null when the
// viewer isn't friends with the target (or the target doesn't exist), which the
// page renders as a gentle "not friends" state rather than leaking existence.
export const getFriendShelf = query({
  // Routed by the friend's `users` document id — a URL-safe Convex id, never the
  // Clerk tokenIdentifier (which contains "://" and "|" and can't survive a
  // single dynamic route segment).
  // Plain string (from the URL); a malformed id resolves to null below.
  args: { friendId: v.string() },
  handler: async (ctx, args) => {
    const me = await getUserId(ctx)
    if (!me) return null

    const friendId = ctx.db.normalizeId("users", args.friendId)
    if (!friendId) return null
    const profile = await ctx.db.get(friendId)
    if (!profile) return null
    if (profile.userId === me) return null // use your own shelf views
    if (!(await areFriends(ctx, me, profile.userId))) return null

    // Drop any shelf the owner has hidden from friends before anything else sees it.
    const hidden = hiddenShelfSet(profile)
    const books = (
      await ctx.db
        .query("books")
        .withIndex("by_user", (q) => q.eq("userId", profile.userId))
        .collect()
    ).filter((b) => !hidden.has(b.ownership))

    return {
      profile: toPublicProfile(profile),
      books: await Promise.all(
        books
          .sort((a, b) => b.addedAt - a.addedAt)
          .map(async (b) => ({
            ...toSharedBook(b),
            coverUrl: b.coverStorageId
              ? ((await ctx.storage.getUrl(b.coverStorageId)) ?? undefined)
              : undefined,
          })),
      ),
    }
  },
})

// "Trae has this" on a book page: which friends have the same book, and how
// they relate to it. Looked up by the book's workKey/isbn indexes (a title-only
// book has no shared identity, so it shows nobody). Hidden shelves stay hidden.
export const friendsWithBook = query({
  args: { bookId: v.id("books") },
  handler: async (ctx, { bookId }) => {
    const me = await getUserId(ctx)
    if (!me) return []
    const book = await ctx.db.get(bookId)
    if (!book || book.userId !== me) return []

    const copies: Doc<"books">[] = []
    if (book.workKey) {
      copies.push(...(await ctx.db.query("books").withIndex("by_workKey", (q) => q.eq("workKey", book.workKey)).collect()))
    }
    if (book.isbn) {
      copies.push(...(await ctx.db.query("books").withIndex("by_isbn", (q) => q.eq("isbn", book.isbn)).collect()))
    }

    const out = new Map<string, { profileId: Doc<"users">["_id"]; displayName: string; avatarUrl?: string; rating?: number; readStatus: Doc<"books">["readStatus"] }>()
    for (const copy of copies) {
      if (copy.userId === me || out.has(copy.userId)) continue
      if (!(await areFriends(ctx, me, copy.userId))) continue
      const profile = await ctx.db
        .query("users")
        .withIndex("by_userId", (q) => q.eq("userId", copy.userId))
        .unique()
      if (!profile || hiddenShelfSet(profile).has(copy.ownership)) continue
      out.set(copy.userId, {
        profileId: profile._id,
        displayName: profile.displayName,
        avatarUrl: profile.avatarUrl,
        rating: copy.rating,
        readStatus: copy.readStatus,
      })
    }
    return [...out.values()]
  },
})
