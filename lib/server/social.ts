import "server-only"
import { db, fromJson, newId, toJson } from "./db"
import { addOrMoveBook, allBooksFor, copiesOf, coverUrlFor, getBook, type AddResult, type Book, type Ownership } from "./books"
import { assertMaxLength, TEXT_LIMITS, UserError } from "./errors"
import { limit } from "./rate-limit"

// Profiles, MCP tokens, friendships, friends' shelves and the friend-sent rec
// inbox. Ported from convex/{users,mcpAuth,friends,shelf,recs}.ts.

type Row = Record<string, unknown>
const opt = <T>(v: unknown): T | undefined => (v === null || v === undefined ? undefined : (v as T))

// ── Profiles ─────────────────────────────────────────────────────────────────

export type Profile = {
  _id: string // profile id — the URL handle in /friends/<id>
  userId: string
  displayName: string
  avatarUrl?: string
  friendCode: string
  timeZone?: string
  mcpToken?: string
  hiddenShelves: Ownership[]
  onboardingDismissedAt?: number
  createdAt: number
}

/** Safe to show friends / code lookups. userId is opaque, so it's harmless. */
export type PublicProfile = { userId: string; displayName: string; avatarUrl?: string }

const toProfile = (r: Row): Profile => ({
  _id: r.id as string,
  userId: r.userId as string,
  displayName: r.displayName as string,
  avatarUrl: opt(r.avatarUrl),
  friendCode: r.friendCode as string,
  timeZone: opt(r.timeZone),
  mcpToken: opt(r.mcpToken),
  hiddenShelves: fromJson<Ownership[]>(r.hiddenShelves, []),
  onboardingDismissedAt: opt(r.onboardingDismissedAt),
  createdAt: r.createdAt as number,
})

export const toPublicProfile = (p: Profile): PublicProfile => ({
  userId: p.userId,
  displayName: p.displayName,
  avatarUrl: p.avatarUrl,
})

export const profileFor = async (userId: string): Promise<Profile | null> => {
  const row = await (await db()).prepare("SELECT * FROM users WHERE userId = ?").bind(userId).first<Row>()
  return row ? toProfile(row) : null
}

const requireProfile = async (userId: string): Promise<Profile> => {
  const p = await profileFor(userId)
  if (!p) throw new UserError("Profile isn't ready yet — reload and try again.")
  return p
}

// Ambiguity-free charset (no 0/O/1/I/L), 8 chars ≈ 850 billion codes.
const CODE_CHARS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"
const CODE_LEN = 8

const mintFriendCode = async (): Promise<string> => {
  const d = await db()
  for (let attempt = 0; attempt < 8; attempt++) {
    const bytes = crypto.getRandomValues(new Uint8Array(CODE_LEN))
    const code = `SHELF-${[...bytes].map((b) => CODE_CHARS[b % CODE_CHARS.length]).join("")}`
    const clash = await d.prepare("SELECT 1 FROM users WHERE friendCode = ?").bind(code).first()
    if (!clash) return code
  }
  throw new UserError("Couldn't mint a unique friend code — try again.")
}

/** Create the profile for a new account (sign-up). */
export const createProfile = async (userId: string, displayName: string): Promise<Profile> => {
  const name = displayName.trim().slice(0, 80) || "Reader"
  const id = newId()
  const friendCode = await mintFriendCode()
  const now = Date.now()
  await (await db())
    .prepare("INSERT INTO users (id, userId, displayName, friendCode, createdAt) VALUES (?, ?, ?, ?, ?)")
    .bind(id, userId, name, friendCode, now)
    .run()
  return { _id: id, userId, displayName: name, friendCode, hiddenShelves: [], createdAt: now }
}

/** The caller's own profile, trimmed (no mcpToken — Settings reads it separately). */
export const getMyProfile = async (userId: string) => {
  const p = await profileFor(userId)
  if (!p) return null
  return { ...toPublicProfile(p), friendCode: p.friendCode, timeZone: p.timeZone, hiddenShelves: p.hiddenShelves }
}

/** Keep the browser's IANA zone current (for the MCP "read this year"). */
export const syncTimeZone = async (userId: string, timeZone: string): Promise<void> => {
  await (await db()).prepare("UPDATE users SET timeZone = ? WHERE userId = ?").bind(timeZone.slice(0, 64), userId).run()
}

export const setDisplayName = async (userId: string, displayName: string): Promise<void> => {
  const name = displayName.trim()
  if (!name) throw new UserError("Your name can't be empty.")
  assertMaxLength(name, 80, "Name")
  await (await db()).prepare("UPDATE users SET displayName = ? WHERE userId = ?").bind(name, userId).run()
}

export const setHiddenShelves = async (userId: string, shelves: Ownership[]): Promise<Ownership[]> => {
  await requireProfile(userId)
  const unique = [...new Set(shelves)]
  await (await db()).prepare("UPDATE users SET hiddenShelves = ? WHERE userId = ?").bind(toJson(unique), userId).run()
  return unique
}

/** The Shelf "Getting started" checklist; null once dismissed. */
export const onboardingStatus = async (userId: string) => {
  const p = await profileFor(userId)
  if (!p || p.onboardingDismissedAt) return null
  const d = await db()
  const anyBook = await d.prepare("SELECT 1 FROM books WHERE userId = ? LIMIT 1").bind(userId).first()
  const anyStarted = await d
    .prepare("SELECT 1 FROM books WHERE userId = ? AND readStatus IN ('reading', 'read') LIMIT 1")
    .bind(userId)
    .first()
  const anyFriendship = await d
    .prepare("SELECT 1 FROM friendships WHERE requesterId = ? OR addresseeId = ? LIMIT 1")
    .bind(userId, userId)
    .first()
  return {
    addedBook: anyBook !== null,
    setStatus: anyStarted !== null,
    addedFriend: anyFriendship !== null,
    connectedClaude: p.mcpToken !== undefined,
  }
}

export const dismissOnboarding = async (userId: string): Promise<void> => {
  await requireProfile(userId)
  await (await db()).prepare("UPDATE users SET onboardingDismissedAt = ? WHERE userId = ?").bind(Date.now(), userId).run()
}

/** Normalize a typed code: trim, uppercase, with/without "SHELF-". "" if empty. */
export const normalizeCode = (raw: string): string => {
  const cleaned = raw.trim().toUpperCase().replace(/\s+/g, "")
  const body = cleaned.startsWith("SHELF-") ? cleaned.slice(6) : cleaned
  return body ? `SHELF-${body}` : ""
}

const profileByCode = async (code: string): Promise<Profile | null> => {
  const row = await (await db()).prepare("SELECT * FROM users WHERE friendCode = ?").bind(code).first<Row>()
  return row ? toProfile(row) : null
}

/** Resolve a friend code (the /add/[code] landing). Spends a friendCodeLookup
 *  token; a miss returns null rather than throwing, so the token stays spent. */
export const lookupProfileByCode = async (userId: string, rawCode: string): Promise<PublicProfile | null> => {
  const code = normalizeCode(rawCode)
  if (!code) return null
  if (!(await limit("friendCodeLookup", userId)).ok) {
    throw new UserError("Too many friend-code lookups — try again in a few minutes.")
  }
  const p = await profileByCode(code)
  return p && p.userId !== userId ? toPublicProfile(p) : null
}

// ── MCP token (the claude.ai connector's bearer secret) ─────────────────────

const TOKEN_CHARS = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"
const mintMcpToken = (): string => {
  const bytes = crypto.getRandomValues(new Uint8Array(40))
  return `shelf_${[...bytes].map((b) => TOKEN_CHARS[b % TOKEN_CHARS.length]).join("")}`
}

export const getMyMcpToken = async (userId: string): Promise<string | null> =>
  (await profileFor(userId))?.mcpToken ?? null

/** Mint (or replace) the caller's MCP token. Replacing breaks the old URL. */
export const generateMcpToken = async (userId: string): Promise<string> => {
  await requireProfile(userId)
  const token = mintMcpToken()
  await (await db()).prepare("UPDATE users SET mcpToken = ? WHERE userId = ?").bind(token, userId).run()
  return token
}

export const revokeMcpToken = async (userId: string): Promise<void> => {
  await (await db()).prepare("UPDATE users SET mcpToken = NULL WHERE userId = ?").bind(userId).run()
}

export const userIdForMcpToken = async (token: string): Promise<string | null> => {
  if (!token.startsWith("shelf_")) return null
  const row = await (await db()).prepare("SELECT userId FROM users WHERE mcpToken = ?").bind(token).first<{ userId: string }>()
  return row?.userId ?? null
}

// ── Friendships ──────────────────────────────────────────────────────────────

type Friendship = { id: string; requesterId: string; addresseeId: string; status: "pending" | "accepted"; createdAt: number }

const findFriendship = async (a: string, b: string): Promise<Friendship | null> =>
  await (await db())
    .prepare(
      "SELECT * FROM friendships WHERE (requesterId = ? AND addresseeId = ?) OR (requesterId = ? AND addresseeId = ?) LIMIT 1",
    )
    .bind(a, b, b, a)
    .first<Friendship>()

export const areFriends = async (a: string, b: string): Promise<boolean> => (await findFriendship(a, b))?.status === "accepted"

/** The userIds of my accepted friends. */
export const friendIdsOf = async (me: string): Promise<string[]> => {
  const { results } = await (await db())
    .prepare("SELECT requesterId, addresseeId FROM friendships WHERE status = 'accepted' AND (requesterId = ? OR addresseeId = ?)")
    .bind(me, me)
    .all<{ requesterId: string; addresseeId: string }>()
  return results.map((f) => (f.requesterId === me ? f.addresseeId : f.requesterId))
}

export const getFriends = async (me: string) => {
  const { results } = await (await db())
    .prepare("SELECT * FROM friendships WHERE status = 'accepted' AND (requesterId = ? OR addresseeId = ?)")
    .bind(me, me)
    .all<Friendship>()
  const friends = await Promise.all(
    results.map(async (f) => {
      const p = await profileFor(f.requesterId === me ? f.addresseeId : f.requesterId)
      return p ? { ...toPublicProfile(p), profileId: p._id, friendshipId: f.id } : null
    }),
  )
  return friends.filter((f): f is NonNullable<typeof f> => f !== null).sort((a, b) => a.displayName.localeCompare(b.displayName))
}

const pendingRequests = async (column: "addresseeId" | "requesterId", me: string) => {
  const other = column === "addresseeId" ? "requesterId" : "addresseeId"
  const { results } = await (await db())
    .prepare(`SELECT * FROM friendships WHERE ${column} = ? AND status = 'pending' ORDER BY createdAt DESC`)
    .bind(me)
    .all<Friendship>()
  const out = await Promise.all(
    results.map(async (f) => {
      const p = await profileFor(f[other])
      return p ? { ...toPublicProfile(p), friendshipId: f.id } : null
    }),
  )
  return out.filter((r): r is NonNullable<typeof r> => r !== null)
}

export const getIncomingRequests = (me: string) => pendingRequests("addresseeId", me)
export const getOutgoingRequests = (me: string) => pendingRequests("requesterId", me)

type RequestResult = { result: "sent" | "accepted" | "not_found" }

// Create (or complete) the friendship. If they already asked me, this accepts.
const requestFriendship = async (me: string, target: Profile): Promise<RequestResult> => {
  if (target.userId === me) throw new UserError("That's your own code.")
  const existing = await findFriendship(me, target.userId)
  const d = await db()
  if (existing) {
    if (existing.status === "accepted") throw new UserError(`You and ${target.displayName} are already friends.`)
    if (existing.addresseeId === me) {
      await d.prepare("UPDATE friendships SET status = 'accepted', respondedAt = ? WHERE id = ?").bind(Date.now(), existing.id).run()
      return { result: "accepted" }
    }
    throw new UserError("You've already sent them a request.")
  }
  await d
    .prepare("INSERT INTO friendships (id, requesterId, addresseeId, status, createdAt) VALUES (?, ?, ?, 'pending', ?)")
    .bind(newId(), me, target.userId, Date.now())
    .run()
  return { result: "sent" }
}

/** Friends page "add by code". Spends a friendCodeLookup token; an unknown
 *  code returns not_found (the token stays spent — wrong guesses aren't free). */
export const sendRequestByCode = async (me: string, rawCode: string): Promise<RequestResult> => {
  const code = normalizeCode(rawCode)
  if (!code) throw new UserError("Enter a friend code.")
  if (!(await limit("friendCodeLookup", me)).ok) {
    throw new UserError("Too many friend-code tries — wait a few minutes and try again.")
  }
  const target = await profileByCode(code)
  return target ? requestFriendship(me, target) : { result: "not_found" }
}

/** The share-link page, after lookupProfileByCode spent this visit's token. Takes
 *  an opaque user id (not a guessable code), so it isn't throttled again. */
export const sendRequestToUser = async (me: string, userId: string): Promise<RequestResult> => {
  const target = await profileFor(userId)
  return target ? requestFriendship(me, target) : { result: "not_found" }
}

export const respondToRequest = async (me: string, friendshipId: string, accept: boolean): Promise<void> => {
  const d = await db()
  const f = await d.prepare("SELECT * FROM friendships WHERE id = ?").bind(friendshipId).first<Friendship>()
  if (!f || f.addresseeId !== me || f.status !== "pending") throw new UserError("That request is no longer available.")
  if (accept) await d.prepare("UPDATE friendships SET status = 'accepted', respondedAt = ? WHERE id = ?").bind(Date.now(), f.id).run()
  else await d.prepare("DELETE FROM friendships WHERE id = ?").bind(f.id).run()
}

export const removeFriend = async (me: string, friendshipId: string): Promise<void> => {
  const d = await db()
  const f = await d.prepare("SELECT * FROM friendships WHERE id = ?").bind(friendshipId).first<Friendship>()
  if (!f || (f.requesterId !== me && f.addresseeId !== me)) throw new UserError("Friendship not found.")
  await d.prepare("DELETE FROM friendships WHERE id = ?").bind(f.id).run()
}

// ── Friends' shelves ─────────────────────────────────────────────────────────

export type SharedBook = Pick<
  Book,
  | "_id" | "title" | "authors" | "coverId" | "coverUrlFallback" | "coverUrl" | "workKey" | "isbn"
  | "firstPublishYear" | "pageCount" | "subjects" | "description" | "ownership" | "readStatus" | "rating" | "review" | "addedAt"
>

const toSharedBook = (b: Book): SharedBook => ({
  _id: b._id,
  title: b.title,
  authors: b.authors,
  coverId: b.coverId,
  coverUrlFallback: b.coverUrlFallback,
  coverUrl: b.coverUrl,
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

/** A friend's shelf by profile id; null unless we're friends. Hidden shelves dropped. */
export const getFriendShelf = async (me: string, profileId: string) => {
  const row = await (await db()).prepare("SELECT * FROM users WHERE id = ?").bind(profileId).first<Row>()
  if (!row) return null
  const profile = toProfile(row)
  if (profile.userId === me || !(await areFriends(me, profile.userId))) return null
  const hidden = new Set(profile.hiddenShelves)
  const books = (await allBooksFor(profile.userId)).filter((b) => !hidden.has(b.ownership))
  return { profile: toPublicProfile(profile), books: books.map(toSharedBook) }
}

/** "Trae has this" on a book page: friends with the same book (workKey/isbn). */
export const friendsWithBook = async (me: string, bookId: string) => {
  const book = await getBook(me, bookId)
  if (!book) return []
  const friends = new Set(await friendIdsOf(me))
  const out = new Map<string, { profileId: string; displayName: string; avatarUrl?: string; rating?: number; readStatus: Book["readStatus"] }>()
  for (const copy of await copiesOf(book)) {
    if (!friends.has(copy.userId) || out.has(copy.userId)) continue
    const p = await profileFor(copy.userId)
    if (!p || p.hiddenShelves.includes(copy.ownership)) continue
    out.set(copy.userId, { profileId: p._id, displayName: p.displayName, avatarUrl: p.avatarUrl, rating: copy.rating, readStatus: copy.readStatus })
  }
  return [...out.values()]
}

// ── Friend-sent recommendations (the inbox) ─────────────────────────────────

export type RecSnapshot = {
  title: string
  authors: string[]
  isbn?: string
  coverId?: number
  coverUrlFallback?: string
  coverKey?: string
  workKey?: string
  firstPublishYear?: number
  pageCount?: number
}

const toRec = (r: Row) => ({
  _id: r.id as string,
  fromUserId: r.fromUserId as string,
  toUserId: r.toUserId as string,
  title: r.title as string,
  authors: fromJson<string[]>(r.authors, []),
  isbn: opt<string>(r.isbn),
  coverId: opt<number>(r.coverId),
  coverUrlFallback: opt<string>(r.coverUrlFallback),
  coverKey: opt<string>(r.coverKey),
  workKey: opt<string>(r.workKey),
  firstPublishYear: opt<number>(r.firstPublishYear),
  pageCount: opt<number>(r.pageCount),
  message: opt<string>(r.message),
  status: r.status as "unread" | "read",
  createdAt: r.createdAt as number,
})

export const getInbox = async (me: string) => {
  const d = await db()
  const { results } = await d.prepare("SELECT * FROM recommendations WHERE toUserId = ? ORDER BY createdAt DESC").bind(me).all<Row>()
  return Promise.all(
    results.map(toRec).map(async (rec) => {
      const sender = await profileFor(rec.fromUserId)
      // The sender's uploaded cover only while their book (and its file) still exists.
      const coverLive = rec.coverKey
        ? (await d.prepare("SELECT 1 FROM books WHERE coverKey = ?").bind(rec.coverKey).first()) !== null
        : false
      return { ...rec, coverUrl: coverLive ? coverUrlFor(rec.coverKey) : undefined, from: sender ? toPublicProfile(sender) : null }
    }),
  )
}

export const unreadCount = async (me: string): Promise<number> => {
  const row = await (await db())
    .prepare("SELECT count(*) AS n FROM recommendations WHERE toUserId = ? AND status = 'unread'")
    .bind(me)
    .first<{ n: number }>()
  return row?.n ?? 0
}

export const markAllRead = async (me: string): Promise<void> => {
  await (await db()).prepare("UPDATE recommendations SET status = 'read' WHERE toUserId = ? AND status = 'unread'").bind(me).run()
}

/** Send a friend a book snapshot. Friends only; an uploaded cover must be on one of my books. */
export const sendRec = async (me: string, toUserId: string, book: RecSnapshot, rawMessage?: string): Promise<void> => {
  if (toUserId === me) throw new UserError("You can't recommend to yourself.")
  if (!(await areFriends(me, toUserId))) throw new UserError("You can only recommend books to friends.")
  const message = rawMessage?.trim() || undefined
  assertMaxLength(book.title, TEXT_LIMITS.title, "Title")
  assertMaxLength(message, TEXT_LIMITS.message, "Note")
  const d = await db()
  if (book.coverKey) {
    const mine = await d.prepare("SELECT 1 FROM books WHERE userId = ? AND coverKey = ?").bind(me, book.coverKey).first()
    if (!mine) throw new UserError("That cover isn't on one of your books.")
  }
  await d
    .prepare(
      `INSERT INTO recommendations (id, fromUserId, toUserId, title, authors, isbn, coverId, coverUrlFallback, coverKey,
        workKey, firstPublishYear, pageCount, message, status, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'unread', ?)`,
    )
    .bind(
      newId(), me, toUserId, book.title, toJson(book.authors), book.isbn ?? null, book.coverId ?? null,
      book.coverUrlFallback ?? null, book.coverKey ?? null, book.workKey ?? null, book.firstPublishYear ?? null,
      book.pageCount ?? null, message ?? null, Date.now(),
    )
    .run()
}

const ownedRec = async (me: string, recId: string) => {
  const row = await (await db()).prepare("SELECT * FROM recommendations WHERE id = ?").bind(recId).first<Row>()
  const rec = row ? toRec(row) : null
  if (!rec || rec.toUserId !== me) throw new UserError("Recommendation not found.")
  return rec
}

/** Put a friend's rec on my shelf and clear it from the inbox. */
export const addRecToShelf = async (
  me: string,
  recId: string,
  ownership: "owned" | "wishlist",
  enrichLater: (id: string) => Promise<void>,
): Promise<AddResult> => {
  const rec = await ownedRec(me, recId)
  const result = await addOrMoveBook(
    me,
    {
      title: rec.title,
      authors: rec.authors,
      isbn: rec.isbn,
      coverId: rec.coverId,
      coverUrlFallback: rec.coverUrlFallback,
      workKey: rec.workKey,
      firstPublishYear: rec.firstPublishYear,
      pageCount: rec.pageCount,
      ownership,
    },
    enrichLater,
  )
  await (await db()).prepare("DELETE FROM recommendations WHERE id = ?").bind(rec._id).run()
  return result
}

export const dismissRec = async (me: string, recId: string): Promise<void> => {
  const rec = await ownedRec(me, recId)
  await (await db()).prepare("DELETE FROM recommendations WHERE id = ?").bind(rec._id).run()
}

