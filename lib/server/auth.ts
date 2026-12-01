import "server-only"
import { pbkdf2Async } from "@noble/hashes/pbkdf2.js"
import { sha256 } from "@noble/hashes/sha2.js"
import { db, newId } from "./db"

/**
 * Accounts and sessions, ported from Kindling's lib/auth.ts (the
 * personal-context-mcp / Tangle / Kindling pattern). No third-party auth
 * provider: email plus password, PBKDF2 via Web Crypto, and opaque session ids
 * behind an httpOnly cookie.
 *
 * The hashing, compare, session-id and cookie code is Kindling's, unchanged.
 * Only storage differs: accounts and sessions live in D1 (accounts, sessions,
 * passwordSetups tables — migrations/0001_init.sql) instead of Upstash Redis.
 */

export const SESSION_COOKIE = "libralex_session"
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30 // 30 days
const SETUP_TTL_MS = 24 * 60 * 60 * 1000 // set-password links live a day

// ─── Types ───────────────────────────────────────────────────────────────────

export interface Account {
  id: string
  email: string
  passwordHash: string | null // base64; null until a set-password link is used
  salt: string | null // base64
  iterations: number | null
  hash: string | null // e.g. "SHA-256"
  createdAt: number
}

export type PublicAccount = Pick<Account, "id" | "email" | "createdAt">

/** The hash and salt must never leave the server, so every response goes through this. */
export const publicAccount = (a: Account): PublicAccount => ({
  id: a.id,
  email: a.email,
  createdAt: a.createdAt,
})

// ─── Password hashing (Kindling, verbatim) ───────────────────────────────────

// Workers refuses native PBKDF2 above 100k iterations ("Pbkdf2 failed:
// iteration counts above 100000 are not supported"), so new hashes use 100k.
// Older 600k records still verify through the pure-JS fallback in derive().
const PBKDF2_ITERATIONS = 100_000
const NATIVE_PBKDF2_MAX = 100_000
const PBKDF2_HASH = "SHA-256"
const SALT_BYTES = 16
const KEY_BYTES = 32

export const MIN_PASSWORD_LENGTH = 10

const toB64 = (buf: ArrayBuffer): string => Buffer.from(new Uint8Array(buf)).toString("base64")

const fromB64 = (s: string): Uint8Array => new Uint8Array(Buffer.from(s, "base64"))

const derive = async (
  password: string,
  salt: Uint8Array,
  iterations: number,
  hash: string,
): Promise<ArrayBuffer> => {
  if (iterations > NATIVE_PBKDF2_MAX) {
    if (hash !== "SHA-256") throw new Error(`Unsupported PBKDF2 hash: ${hash}`)
    const out = await pbkdf2Async(sha256, password, salt, { c: iterations, dkLen: KEY_BYTES })
    return out.buffer as ArrayBuffer
  }
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  )
  return crypto.subtle.deriveBits(
    { name: "PBKDF2", salt: salt as unknown as BufferSource, iterations, hash },
    keyMaterial,
    KEY_BYTES * 8,
  )
}

export const hashPassword = async (
  password: string,
): Promise<Pick<Account, "passwordHash" | "salt" | "iterations" | "hash">> => {
  const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES))
  const bits = await derive(password, salt, PBKDF2_ITERATIONS, PBKDF2_HASH)
  return {
    passwordHash: toB64(bits),
    salt: toB64(salt.buffer as ArrayBuffer),
    iterations: PBKDF2_ITERATIONS,
    hash: PBKDF2_HASH,
  }
}

/** Length-independent compare, so a wrong password can't be timed out character by character. */
const timingSafeEqual = (a: Uint8Array, b: Uint8Array): boolean => {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i]
  return diff === 0
}

export const verifyPassword = async (account: Account, password: string): Promise<boolean> => {
  // An imported account has no password until its set-password link is used.
  if (!account.passwordHash || !account.salt) return false
  const bits = await derive(
    password,
    fromB64(account.salt),
    // Read off the record rather than the constant, so raising the cost later
    // doesn't lock out everyone who signed up before.
    account.iterations ?? PBKDF2_ITERATIONS,
    account.hash ?? PBKDF2_HASH,
  )
  return timingSafeEqual(new Uint8Array(bits), fromB64(account.passwordHash))
}

// ─── Accounts (D1) ───────────────────────────────────────────────────────────

export const normalizeEmail = (email: string): string => email.trim().toLowerCase()

export const getAccount = async (email: string): Promise<Account | null> =>
  await (await db()).prepare("SELECT * FROM accounts WHERE email = ?").bind(normalizeEmail(email)).first<Account>()

export const getAccountById = async (id: string): Promise<Account | null> =>
  await (await db()).prepare("SELECT * FROM accounts WHERE id = ?").bind(id).first<Account>()

/** Create an account. `password` omitted = an imported account awaiting its set-password link. */
export const createAccount = async (email: string, password?: string): Promise<Account> => {
  const hashed = password ? await hashPassword(password) : { passwordHash: null, salt: null, iterations: null, hash: null }
  const account: Account = { id: newId(), email: normalizeEmail(email), createdAt: Date.now(), ...hashed }
  await (await db())
    .prepare(
      "INSERT INTO accounts (id, email, passwordHash, salt, iterations, hash, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(account.id, account.email, account.passwordHash, account.salt, account.iterations, account.hash, account.createdAt)
    .run()
  return account
}

export const setPassword = async (accountId: string, password: string): Promise<void> => {
  const h = await hashPassword(password)
  await (await db())
    .prepare("UPDATE accounts SET passwordHash = ?, salt = ?, iterations = ?, hash = ? WHERE id = ?")
    .bind(h.passwordHash, h.salt, h.iterations, h.hash, accountId)
    .run()
}

// ─── Sessions (D1) ───────────────────────────────────────────────────────────

const randomB64Url = (bytes: number): string =>
  Buffer.from(crypto.getRandomValues(new Uint8Array(bytes))).toString("base64url")

export const createSession = async (accountId: string): Promise<string> => {
  const sid = randomB64Url(32)
  await (await db())
    .prepare("INSERT INTO sessions (id, accountId, expiresAt) VALUES (?, ?, ?)")
    .bind(sid, accountId, Date.now() + SESSION_TTL_SECONDS * 1000)
    .run()
  return sid
}

/** The account id behind a session cookie, or null (missing, unknown or expired). */
export const readSession = async (sid: string | undefined): Promise<string | null> => {
  if (!sid) return null
  const row = await (await db())
    .prepare("SELECT accountId FROM sessions WHERE id = ? AND expiresAt > ?")
    .bind(sid, Date.now())
    .first<{ accountId: string }>()
  return row?.accountId ?? null
}

export const destroySession = async (sid: string | undefined): Promise<void> => {
  if (sid) await (await db()).prepare("DELETE FROM sessions WHERE id = ?").bind(sid).run()
}

/** Expired sessions and setup links, swept by the scheduled handler. */
export const sweepExpired = async (): Promise<void> => {
  const d = await db()
  const now = Date.now()
  await d.batch([
    d.prepare("DELETE FROM sessions WHERE expiresAt <= ?").bind(now),
    d.prepare("DELETE FROM passwordSetups WHERE expiresAt <= ?").bind(now),
  ])
}

export const sessionCookie = (sid: string): string =>
  `${SESSION_COOKIE}=${sid}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${SESSION_TTL_SECONDS}`

export const clearedCookie = (): string => `${SESSION_COOKIE}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`

/** Parsed off the raw header rather than next/headers, so this works in any runtime. */
export const readCookie = (req: Request, name: string): string | undefined => {
  const header = req.headers.get("cookie")
  if (!header) return undefined
  for (const part of header.split(";")) {
    const [k, ...v] = part.trim().split("=")
    if (k === name) return v.join("=")
  }
  return undefined
}

/** Resolve the signed-in account id from a request cookie, or null. */
export const requestUserId = async (req: Request): Promise<string | null> =>
  readSession(readCookie(req, SESSION_COOKIE))

// ─── Set-password links (imported accounts, lost passwords) ──────────────────

export const createPasswordSetup = async (accountId: string): Promise<string> => {
  const token = randomB64Url(32)
  await (await db())
    .prepare("INSERT INTO passwordSetups (token, accountId, expiresAt) VALUES (?, ?, ?)")
    .bind(token, accountId, Date.now() + SETUP_TTL_MS)
    .run()
  return token
}

/** Use a set-password link: sets the password and burns the token. The account id, or null if invalid/expired. */
export const consumePasswordSetup = async (token: string, password: string): Promise<string | null> => {
  const d = await db()
  const row = await d
    .prepare("SELECT accountId FROM passwordSetups WHERE token = ? AND expiresAt > ?")
    .bind(token, Date.now())
    .first<{ accountId: string }>()
  if (!row) return null
  await setPassword(row.accountId, password)
  await d.prepare("DELETE FROM passwordSetups WHERE accountId = ?").bind(row.accountId).run()
  return row.accountId
}

// ─── Client identity for rate limits (Kindling, verbatim) ────────────────────

// Cloudflare sets CF-Connecting-IP to the real client; x-forwarded-for is the
// fallback for local dev.
export const clientIp = (req: Request): string =>
  req.headers.get("cf-connecting-ip") ||
  req.headers.get("x-forwarded-for")?.split(",")[0].trim() ||
  req.headers.get("x-real-ip") ||
  "unknown"
