import { z } from "zod"
import { clientIp } from "@/lib/server/auth"
import { UserError } from "@/lib/server/errors"
import { limit } from "@/lib/server/rate-limit"
import { claimBook, unclaimBook } from "@/lib/server/wishlist-share"

// Gift claims on a public wishlist link (/w/<token>). Public on purpose: the
// visitor has no account, so the token in the URL is the permission and the
// per-IP rate limit keeps it from being hammered. Kept out of /api/rpc so that
// route never has to handle signed-out callers.

const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("claim"), bookId: z.string().min(1).max(100) }),
  z.object({ action: z.literal("unclaim"), secret: z.string().min(1).max(100) }),
])

export async function POST(req: Request, { params }: { params: Promise<{ token: string }> }): Promise<Response> {
  const { token } = await params
  const parsed = Body.safeParse(await req.json().catch(() => null))
  if (!parsed.success) return Response.json({ error: "Invalid request." }, { status: 400 })

  if (!(await limit("wishlistClaim", clientIp(req))).ok) {
    return Response.json({ error: "Too many tries — wait a few minutes and try again." }, { status: 429 })
  }

  try {
    if (parsed.data.action === "claim") {
      return Response.json({ data: await claimBook(token, parsed.data.bookId) })
    }
    await unclaimBook(token, parsed.data.secret)
    return Response.json({ data: null })
  } catch (err) {
    if (err instanceof UserError) return Response.json({ error: err.message }, { status: 400 })
    console.error("wishlist claim failed", err)
    return Response.json({ error: "Something went wrong." }, { status: 500 })
  }
}
