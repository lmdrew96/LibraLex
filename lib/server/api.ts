import "server-only"
import { z } from "zod"
import * as books from "./books"
import { afterResponse } from "./db"
import * as picks from "./picks"
import * as social from "./social"
import * as wishlistShare from "./wishlist-share"

// Every function the client can call through /api/rpc/<name>, with the same
// names the Convex API had (books.listBooks, picks.getPicks, …) so the client
// swap is mechanical. Each handler gets the signed-in user's id; args are
// validated here (the old Convex `v.*` validators). Cover upload/remove
// (app/api/books/[id]/cover) and auth (app/api/auth/*) have their own routes.

const ownership = z.enum(["owned", "wishlist", "none"])
const readStatus = z.enum(["unread", "reading", "read"])
const id = z.string().min(1).max(100)
const none = z.object({}).strict()

// New books are enriched after the response, like Convex's scheduler did.
const enrichLater = (bookId: string): Promise<void> => afterResponse(books.enrichBookById(bookId))

const bookFields = {
  title: z.string(),
  authors: z.array(z.string()),
  isbn: z.string().optional(),
  coverId: z.number().optional(),
  coverUrlFallback: z.string().optional(),
  workKey: z.string().optional(),
  firstPublishYear: z.number().optional(),
  pageCount: z.number().optional(),
}

type Handler = { args: z.ZodType; run: (userId: string, args: never) => Promise<unknown> }
const fn = <S extends z.ZodType, R>(args: S, run: (userId: string, args: z.infer<S>) => Promise<R>) => ({ args, run })

export const API = {
  // ── books ──
  "books.listBooks": fn(z.object({ ownership: ownership.optional(), readStatus: readStatus.optional() }), (u, a) =>
    books.listBooks(u, a),
  ),
  "books.getBook": fn(z.object({ id: z.string() }), (u, a) => books.getBook(u, a.id)),
  "books.communityRating": fn(z.object({ workKey: z.string().optional(), isbn: z.string().optional() }), (_u, a) =>
    books.communityRating(a),
  ),
  "books.addBook": fn(
    z.object({
      ...bookFields,
      description: z.string().optional(),
      categories: z.array(z.string()).optional(),
      subjects: z.array(z.string()).optional(),
      averageRating: z.number().optional(),
      ratingsCount: z.number().optional(),
      ownership,
      readStatus: readStatus.optional(),
    }),
    (u, a) => books.addOrMoveBook(u, a, enrichLater),
  ),
  "books.updateBook": fn(
    z.object({
      id,
      patch: z.object({
        readStatus: readStatus.optional(),
        rating: z.number().nullable().optional(),
        review: z.string().optional(),
        ownership: ownership.optional(),
        title: z.string().optional(),
        authors: z.array(z.string()).optional(),
        finishedAt: z.number().nullable().optional(),
      }),
    }),
    async (u, a) => {
      const { picksStale } = await books.updateBook(u, a.id, a.patch)
      if (picksStale) await picks.markPicksStale(u)
    },
  ),
  "books.deleteBook": fn(z.object({ id }), (u, a) => books.deleteBook(u, a.id)),
  "books.undateReadBooks": fn(none, (u) => books.undateReadBooks(u)),
  "books.refetchMetadata": fn(z.object({ id }), (u, a) => books.refetchMetadata(u, a.id)),

  // ── profile ──
  "users.getMyProfile": fn(none, (u) => social.getMyProfile(u)),
  "users.syncTimeZone": fn(z.object({ timeZone: z.string().max(64) }), (u, a) => social.syncTimeZone(u, a.timeZone)),
  "users.setDisplayName": fn(z.object({ displayName: z.string() }), (u, a) => social.setDisplayName(u, a.displayName)),
  "users.setHiddenShelves": fn(z.object({ shelves: z.array(ownership) }), (u, a) => social.setHiddenShelves(u, a.shelves)),
  "users.onboardingStatus": fn(none, (u) => social.onboardingStatus(u)),
  "users.dismissOnboarding": fn(none, (u) => social.dismissOnboarding(u)),
  "users.lookupProfileByCode": fn(z.object({ code: z.string().max(40) }), (u, a) => social.lookupProfileByCode(u, a.code)),

  // ── MCP token ──
  "mcpAuth.getMyMcpToken": fn(none, (u) => social.getMyMcpToken(u)),
  "mcpAuth.generateMcpToken": fn(none, (u) => social.generateMcpToken(u)),
  "mcpAuth.revokeMcpToken": fn(none, (u) => social.revokeMcpToken(u)),

  // ── Public wishlist link (the /w/<token> page itself is public) ──
  "wishlistShare.getToken": fn(none, (u) => wishlistShare.getShareToken(u)),
  "wishlistShare.generateToken": fn(none, (u) => wishlistShare.generateShareToken(u)),
  "wishlistShare.revokeToken": fn(none, (u) => wishlistShare.revokeShareToken(u)),

  // ── friends ──
  "friends.getFriends": fn(none, (u) => social.getFriends(u)),
  "friends.getIncomingRequests": fn(none, (u) => social.getIncomingRequests(u)),
  "friends.getOutgoingRequests": fn(none, (u) => social.getOutgoingRequests(u)),
  "friends.sendRequestByCode": fn(z.object({ code: z.string().max(40) }), (u, a) => social.sendRequestByCode(u, a.code)),
  "friends.sendRequestToUser": fn(z.object({ userId: id }), (u, a) => social.sendRequestToUser(u, a.userId)),
  "friends.respondToRequest": fn(z.object({ friendshipId: id, accept: z.boolean() }), (u, a) =>
    social.respondToRequest(u, a.friendshipId, a.accept),
  ),
  "friends.removeFriend": fn(z.object({ friendshipId: id }), (u, a) => social.removeFriend(u, a.friendshipId)),
  "shelf.getFriendShelf": fn(z.object({ friendId: z.string() }), (u, a) => social.getFriendShelf(u, a.friendId)),
  "shelf.friendsWithBook": fn(z.object({ bookId: id }), (u, a) => social.friendsWithBook(u, a.bookId)),

  // ── friend-sent recs ──
  "recs.getInbox": fn(none, (u) => social.getInbox(u)),
  "recs.unreadCount": fn(none, (u) => social.unreadCount(u)),
  "recs.markAllRead": fn(none, (u) => social.markAllRead(u)),
  "recs.sendRec": fn(
    z.object({ toUserId: id, ...bookFields, coverKey: z.string().optional(), message: z.string().optional() }),
    (u, { toUserId, message, ...book }) => social.sendRec(u, toUserId, book, message),
  ),
  "recs.addRecToShelf": fn(z.object({ recId: id, ownership: z.enum(["owned", "wishlist"]) }), (u, a) =>
    social.addRecToShelf(u, a.recId, a.ownership, enrichLater),
  ),
  "recs.dismissRec": fn(z.object({ recId: id }), (u, a) => social.dismissRec(u, a.recId)),

  // ── Claude picks ──
  "picks.getPicks": fn(none, (u) => picks.getPicks(u)),
  "picks.refreshPicks": fn(z.object({ force: z.boolean().optional() }), (u, a) => picks.refreshPicks(u, a.force ?? false)),
  "picks.askForBook": fn(z.object({ query: z.string().max(500) }), (u, a) => picks.askForBook(u, a.query)),
  "picks.dismissPick": fn(z.object({ key: z.string().max(500) }), (u, a) => picks.dismissPick(u, a.key)),
  "picks.undismissPick": fn(z.object({ key: z.string().max(500) }), (u, a) => picks.undismissPick(u, a.key)),
} satisfies Record<string, Handler>

export type ApiName = keyof typeof API
export type ApiArgs<N extends ApiName> = z.input<(typeof API)[N]["args"]>
export type ApiResult<N extends ApiName> = Awaited<ReturnType<(typeof API)[N]["run"]>>
