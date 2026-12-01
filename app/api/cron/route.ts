import { getCloudflareContext } from "@opennextjs/cloudflare"
import { sweepExpired } from "@/lib/server/auth"
import { retryMissingDetails } from "@/lib/server/books"

// The monthly job, called by worker.ts's scheduled() handler (Cron Trigger in
// wrangler.jsonc). Re-enriches books still missing a description (catalog data
// for new releases arrives months late) and clears expired sessions and
// set-password links. Requires the CRON_SECRET header; refuses otherwise.
export async function POST(req: Request): Promise<Response> {
  const { env } = await getCloudflareContext({ async: true })
  const secret = (env as { CRON_SECRET?: string }).CRON_SECRET
  if (!secret || req.headers.get("x-cron-secret") !== secret) return new Response("Forbidden", { status: 403 })

  await sweepExpired()
  const { processed } = await retryMissingDetails()
  return Response.json({ ok: true, booksRetried: processed })
}
