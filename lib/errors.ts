import { ApiError } from "@/lib/api"

/**
 * The message to show a user for a failed call. A 4xx ApiError carries the
 * server's own user-facing wording (lib/server/errors.ts UserError); anything
 * else (5xx, network) falls back to the caller's friendly default.
 */
export const userMessage = (err: unknown, fallback: string): string =>
  err instanceof ApiError && err.status >= 400 && err.status < 500 ? err.message : fallback
