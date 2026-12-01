import { internalMutation } from "./_generated/server"
import { v } from "convex/values"

// One-off: clear every stored embedding/taste-vector before switching embedding
// providers (Voyage voyage-4, 1024 dims → Gemini gemini-embedding-2, 1536 dims).
// A vector from one model is meaningless compared against the other, and Convex's
// vector index is declared with a single fixed dimension count — old 1024-dim
// vectors are incompatible with a 1536-dim index. Run this BEFORE pushing the
// schema change, then re-run the embedding backfill + taste-vector seed:
//   npx convex run migrations:clearEmbeddingsForProviderSwitch
export const clearEmbeddingsForProviderSwitch = internalMutation({
  args: {},
  handler: async (ctx): Promise<{ booksCleared: number; usersCleared: number }> => {
    const vectors = await ctx.db.query("bookEmbeddings").collect()
    for (const e of vectors) await ctx.db.delete(e._id)

    const users = await ctx.db.query("users").collect()
    let usersCleared = 0
    for (const u of users) {
      if (u.tasteVector?.length) {
        await ctx.db.patch(u._id, { tasteVector: undefined, tasteVectorCount: undefined })
        usersCleared++
      }
    }

    return { booksCleared: vectors.length, usersCleared }
  },
})

// One-off: retire the library-loans shelf (v0.60.0). Every "library" book moves
// to the shelf that keeps it visible: read/reading → "none" (Don't own, lives in
// History), unread → "wishlist" (a "none" book can't be unread — it would vanish
// from every list). Read status, rating, review and dates are kept; only the loan
// fields are cleared. A user who hid "library" from friends gets "none" hidden
// instead, so moved books don't become visible. Dry-run first:
//   npx convex run migrations:libraryToNone '{"dryRun": true}'
//   npx convex run migrations:libraryToNone '{"dryRun": false}'
// Then drop "library" + the loan fields from the schema (follow-up patch).
export const libraryToNone = internalMutation({
  args: { dryRun: v.boolean() },
  handler: async (
    ctx,
    { dryRun },
  ): Promise<{ dryRun: boolean; toNone: number; toWishlist: number; strayLoanFields: number; usersHidingLibrary: number }> => {
    const books = await ctx.db.query("books").collect()
    let toNone = 0
    let toWishlist = 0
    let strayLoanFields = 0
    const clearLoan = { checkoutDate: undefined, dueDate: undefined, returned: undefined, libraryName: undefined }
    for (const b of books) {
      if (b.ownership === "library") {
        const ownership = b.readStatus === "unread" ? "wishlist" : "none"
        if (ownership === "none") toNone++
        else toWishlist++
        if (!dryRun) await ctx.db.patch(b._id, { ownership, ...clearLoan })
      } else if (
        b.checkoutDate !== undefined ||
        b.dueDate !== undefined ||
        b.returned !== undefined ||
        b.libraryName !== undefined
      ) {
        strayLoanFields++
        if (!dryRun) await ctx.db.patch(b._id, clearLoan)
      }
    }

    const users = await ctx.db.query("users").collect()
    let usersHidingLibrary = 0
    for (const u of users) {
      if (!u.hiddenShelves?.includes("library")) continue
      usersHidingLibrary++
      if (dryRun) continue
      const rest = u.hiddenShelves.filter((s) => s !== "library")
      await ctx.db.patch(u._id, { hiddenShelves: rest.includes("none") ? rest : [...rest, "none"] })
    }

    return { dryRun, toNone, toWishlist, strayLoanFields, usersHidingLibrary }
  },
})
