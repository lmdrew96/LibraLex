import type { ActionCtx, MutationCtx, QueryCtx } from "./_generated/server"
import { ConvexError } from "convex/values"

// Shared auth helpers for the social modules. Mirrors the inline pattern in
// books.ts: the userId is Clerk's stable tokenIdentifier. Queries stay quiet
// (return empty/null) before auth resolves; mutations reject.

export const getUserId = async (
  ctx: QueryCtx | MutationCtx | ActionCtx,
): Promise<string | null> => {
  const identity = await ctx.auth.getUserIdentity()
  return identity?.tokenIdentifier ?? null
}

export const requireUserId = async (
  ctx: QueryCtx | MutationCtx | ActionCtx,
): Promise<string> => {
  const userId = await getUserId(ctx)
  if (!userId) throw new Error("Not authenticated")
  return userId
}

// Server-side length caps for user-written text. The UI has its own limits, but a
// public mutation can be called directly, so the server enforces them too.
export const TEXT_LIMITS = { title: 500, review: 5000, message: 500 } as const

export const assertMaxLength = (value: string | undefined, max: number, label: string): void => {
  if (value !== undefined && value.length > max) {
    throw new ConvexError(`${label} is too long (max ${max} characters).`)
  }
}
