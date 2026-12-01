import { API, type ApiName } from "@/lib/server/api"
import { requestUserId } from "@/lib/server/auth"
import { UserError } from "@/lib/server/errors"

// One authenticated entry point for the app's data calls: POST /api/rpc/<name>
// with the args as JSON → { data } on success, { error } with 400 for a
// user-facing problem, 401 signed out, 404 unknown function, 500 otherwise.
export async function POST(req: Request, { params }: { params: Promise<{ name: string }> }): Promise<Response> {
  const { name } = await params
  if (!Object.hasOwn(API, name)) return Response.json({ error: "Unknown function." }, { status: 404 })
  const handler = API[name as ApiName]

  const userId = await requestUserId(req)
  if (!userId) return Response.json({ error: "Not signed in." }, { status: 401 })

  let body: unknown
  try {
    body = await req.json()
  } catch {
    body = {}
  }
  const parsed = handler.args.safeParse(body ?? {})
  if (!parsed.success) return Response.json({ error: "Invalid request." }, { status: 400 })

  try {
    const data = await (handler.run as (u: string, a: unknown) => Promise<unknown>)(userId, parsed.data)
    return Response.json({ data: data ?? null })
  } catch (err) {
    if (err instanceof UserError) return Response.json({ error: err.message }, { status: 400 })
    console.error(`rpc ${name} failed`, err)
    return Response.json({ error: "Something went wrong." }, { status: 500 })
  }
}
