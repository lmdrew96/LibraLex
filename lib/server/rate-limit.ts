import "server-only"
import { db } from "./db"

// Token buckets in D1 (the rateLimits table), replacing @convex-dev/rate-limiter.
// Workers' Rate Limiting binding only does 10s/60s windows, so it can't express
// "per hour". Rates match the Convex config they replace.
//
// A spent token stays spent even when the caller's request then fails — a wrong
// friend-code guess must cost a token, or guessing would be free.

const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE

const LIMITS = {
  // Friend-code resolution (share-link lookup + "send request" by code), per user.
  friendCodeLookup: { rate: 20, period: HOUR, capacity: 10 },
  // Each of these is a Claude call (lib/server/picks.ts), per user. Automatic
  // regeneration after finishing/rating a book isn't counted.
  picksRefresh: { rate: 10, period: HOUR, capacity: 3 },
  askForBook: { rate: 20, period: HOUR, capacity: 5 },
  // Gift claims/undos on a public wishlist link, per IP (no account to key on).
  wishlistClaim: { rate: 30, period: HOUR, capacity: 10 },
  // Auth (Kindling's windows): sign-in per IP and per address, so one account
  // can't be ground down from many IPs; sign-up per IP. Keys are hashed.
  signInIp: { rate: 20, period: 15 * MINUTE, capacity: 20 },
  signInEmail: { rate: 8, period: 15 * MINUTE, capacity: 8 },
  signUp: { rate: 5, period: 15 * MINUTE, capacity: 5 },
} as const

export type LimitName = keyof typeof LIMITS

/** Hashed so a raw IP or email never becomes a stored key. */
const hashed = async (id: string): Promise<string> => {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(id))
  return Buffer.from(new Uint8Array(digest)).toString("hex").slice(0, 32)
}

/**
 * Spend one token from `name`'s bucket for `key`. ok=false when it's empty.
 * Fails OPEN on a database error: locking everyone out is worse than a briefly
 * unthrottled window.
 */
export const limit = async (name: LimitName, key: string): Promise<{ ok: boolean }> => {
  const { rate, period, capacity } = LIMITS[name]
  try {
    const d = await db()
    const bucket = `${name}:${await hashed(key)}`
    const now = Date.now()
    const row = await d
      .prepare("SELECT tokens, updatedAt FROM rateLimits WHERE bucket = ?")
      .bind(bucket)
      .first<{ tokens: number; updatedAt: number }>()
    const refilled = row ? Math.min(capacity, row.tokens + ((now - row.updatedAt) * rate) / period) : capacity
    const ok = refilled >= 1
    await d
      .prepare(
        "INSERT INTO rateLimits (bucket, tokens, updatedAt) VALUES (?, ?, ?) ON CONFLICT(bucket) DO UPDATE SET tokens = excluded.tokens, updatedAt = excluded.updatedAt",
      )
      .bind(bucket, ok ? refilled - 1 : refilled, now)
      .run()
    return { ok }
  } catch (err) {
    console.error(`rate limit ${name} failed open`, err)
    return { ok: true }
  }
}

/** Refill a bucket (a successful sign-in clears that address's failures). Best effort. */
export const resetLimit = async (name: LimitName, key: string): Promise<void> => {
  try {
    await (await db()).prepare("DELETE FROM rateLimits WHERE bucket = ?").bind(`${name}:${await hashed(key)}`).run()
  } catch {
    /* best effort */
  }
}
