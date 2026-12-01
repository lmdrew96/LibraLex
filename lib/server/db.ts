import "server-only"
import { getCloudflareContext } from "@opennextjs/cloudflare"

// Cloudflare bindings for the server side (route handlers, server components,
// server actions). The async form works in every Next context, including the
// build-time ones where the sync form throws.

export const db = async (): Promise<D1Database> => (await getCloudflareContext({ async: true })).env.DB

export const covers = async (): Promise<R2Bucket> => (await getCloudflareContext({ async: true })).env.COVERS

/** Run work after the response is sent (picks regeneration, cover cleanup). */
export const afterResponse = async (work: Promise<unknown>): Promise<void> => {
  const { ctx } = await getCloudflareContext({ async: true })
  ctx.waitUntil(
    work.catch((err: unknown) => {
      console.error("background work failed", err)
    }),
  )
}

// ── JSON columns ─────────────────────────────────────────────────────────────

/** Parse a JSON TEXT column; null/blank → fallback. */
export const fromJson = <T>(raw: unknown, fallback: T): T => {
  if (typeof raw !== "string" || raw === "") return fallback
  try {
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

/** Serialize for a JSON TEXT column; undefined/null stays NULL. */
export const toJson = (value: unknown): string | null =>
  value === undefined || value === null ? null : JSON.stringify(value)

export const newId = (): string => crypto.randomUUID()
