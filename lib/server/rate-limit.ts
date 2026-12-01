import "server-only"
import { db } from "./db"

// Token buckets in D1 (the rateLimits table), replacing @convex-dev/rate-limiter.
// Workers' Rate Limiting binding only does 10s/60s windows, so it can't express
// "per hour". Rates match the Convex config they replace.
//
// A spent token stays spent even when the caller's request then fails — a wrong
// friend-code guess must cost a token, or guessing would be free.

const HOUR = 60 * 60 * 1000

const LIMITS = {
  // Friend-code resolution (share-link lookup + "send request" by code), per user.
  friendCodeLookup: { rate: 20, period: HOUR, capacity: 10 },
  // Each of these is a Claude call (lib/server/picks.ts), per user. Automatic
  // regeneration after finishing/rating a book isn't counted.
  picksRefresh: { rate: 10, period: HOUR, capacity: 3 },
  askForBook: { rate: 20, period: HOUR, capacity: 5 },
  // Auth, per client IP (hashed).
  signIn: { rate: 20, period: HOUR, capacity: 10 },
  signUp: { rate: 5, period: HOUR, capacity: 5 },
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
