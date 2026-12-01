import { covers } from "@/lib/server/db"

// Serves a user-uploaded cover from R2. Keys are unguessable (a random uuid per
// upload) and a replaced cover gets a new key, so responses cache for good.
// Public on purpose: a friend's shelf and a sent rec show the owner's cover.
export async function GET(_req: Request, { params }: { params: Promise<{ key: string[] }> }): Promise<Response> {
  const { key } = await params
  const object = await (await covers()).get(["covers", ...key].join("/"))
  if (!object) return new Response("Not found", { status: 404 })
  const headers = new Headers()
  object.writeHttpMetadata(headers)
  headers.set("etag", object.httpEtag)
  headers.set("cache-control", "public, max-age=31536000, immutable")
  return new Response(object.body, { headers })
}
