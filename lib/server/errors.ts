import "server-only"

/** An error whose message is safe and meant for the user (the old ConvexError).
 *  The RPC route returns it as 400 { error }; anything else is a logged 500. */
export class UserError extends Error {}

// Server-side length caps for user-written text. The UI has its own limits, but
// any API call can be made directly, so the server enforces them too.
export const TEXT_LIMITS = { title: 500, review: 5000, message: 500 } as const

export const assertMaxLength = (value: string | undefined, max: number, label: string): void => {
  if (value !== undefined && value.length > max) {
    throw new UserError(`${label} is too long (max ${max} characters).`)
  }
}
