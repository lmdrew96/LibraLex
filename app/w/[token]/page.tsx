import { cache } from "react"
import type { Metadata } from "next"
import { cookies } from "next/headers"
import { readSession, SESSION_COOKIE } from "@/lib/server/auth"
import { getSharedWishlist } from "@/lib/server/wishlist-share"
import { SharedWishlistView } from "@/components/shared-wishlist"

// A public wishlist (no account needed). Rendered on the server so link
// previews get the owner's name; the claim buttons are the client part.
// A signed-in viewer who owns the link gets the claim-free version.

const load = cache(async (token: string) => {
  const viewer = await readSession((await cookies()).get(SESSION_COOKIE)?.value)
  return getSharedWishlist(token, viewer)
})

export async function generateMetadata({ params }: { params: Promise<{ token: string }> }): Promise<Metadata> {
  const data = await load((await params).token)
  return {
    title: data ? `${data.ownerName}’s wishlist` : "Wishlist",
    // Unlisted: reachable by link only.
    robots: { index: false, follow: false },
  }
}

export default async function SharedWishlistPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params
  return <SharedWishlistView token={token} data={await load(token)} />
}
