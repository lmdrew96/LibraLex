import { requestUserId } from "@/lib/server/auth"
import { removeBookCover, setBookCover } from "@/lib/server/books"
import { UserError } from "@/lib/server/errors"

// Upload (POST multipart, field "file") or remove (DELETE) a book's own cover.
// Replaces Convex's generateUploadUrl → POST → setBookCover dance with one call.

const fail = (err: unknown): Response => {
  if (err instanceof UserError) return Response.json({ error: err.message }, { status: 400 })
  console.error("cover upload failed", err)
  return Response.json({ error: "Couldn't save the cover." }, { status: 500 })
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const userId = await requestUserId(req)
  if (!userId) return Response.json({ error: "Not signed in." }, { status: 401 })
  const { id } = await params
  try {
    const file = (await req.formData()).get("file")
    if (!(file instanceof File)) throw new UserError("Choose an image to upload.")
    return Response.json({ data: await setBookCover(userId, id, file) })
  } catch (err) {
    return fail(err)
  }
}

export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const userId = await requestUserId(req)
  if (!userId) return Response.json({ error: "Not signed in." }, { status: 401 })
  const { id } = await params
  try {
    await removeBookCover(userId, id)
    return Response.json({ data: null })
  } catch (err) {
    return fail(err)
  }
}
