import type { AddResult } from "@/convex/shelfAdd"
import { OWNERSHIP_LABELS, type StoredOwnership } from "@/lib/types"

const shelfName = (o: StoredOwnership): string =>
  o === "owned" ? "your shelf" : o === "wishlist" ? "your wishlist" : "your history"

/**
 * Toast copy for an add. Adds dedupe server-side (convex/shelfAdd.ts), so an
 * add can also mean "already there" or "moved from another shelf" — say which.
 * `addedMessage` is the caller's own wording for a genuinely new book.
 */
export const addResultMessage = (result: AddResult, addedMessage: string): string => {
  if (result.status === "exists") return `“${result.title}” is already on ${shelfName(result.ownership)}.`
  if (result.status === "moved")
    return `Moved “${result.title}” from ${OWNERSHIP_LABELS[result.from]} to ${shelfName(result.ownership)}.`
  return addedMessage
}
