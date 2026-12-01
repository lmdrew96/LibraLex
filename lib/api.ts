"use client"

import { useCallback } from "react"
import useSWR, { mutate } from "swr"
import type { ApiArgs, ApiName, ApiResult } from "@/lib/server/api"

// The client side of /api/rpc (lib/server/api.ts). Replaces Convex's useQuery /
// useMutation / useAction with the same function names and fully typed args and
// results.
//
// Freshness without polling: queries refetch when the window regains focus, and
// every write revalidates every open query (so a status change shows on the
// shelf, History and Recs at once — what Convex's live queries used to do).

/** A failed call. `message` is user-facing for 4xx (the server's own words). */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
  }
}

/** Call one API function. Signed out → off to /login (keeping where you were). */
export const rpc = async <N extends ApiName>(name: N, args: ApiArgs<N>): Promise<ApiResult<N>> => {
  const res = await fetch(`/api/rpc/${name}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(args ?? {}),
  })
  const body = (await res.json().catch(() => ({}))) as { data?: ApiResult<N>; error?: string }
  if (res.status === 401 && typeof window !== "undefined") {
    const here = window.location.pathname + window.location.search
    window.location.assign(`/login${here && here !== "/" ? `?redirect_url=${encodeURIComponent(here)}` : ""}`)
  }
  if (!res.ok) throw new ApiError(body.error ?? "Something went wrong.", res.status)
  return body.data as ApiResult<N>
}

/** A live-ish read: undefined while loading, then the result. Pass "skip" to not fetch. */
export const useApi = <N extends ApiName>(name: N, args: ApiArgs<N> | "skip"): ApiResult<N> | undefined => {
  const { data } = useSWR(args === "skip" ? null : [name, args], ([n, a]: [N, ApiArgs<N>]) => rpc(n, a))
  return data
}

/** Revalidate every open query (after a write, or a cover upload). */
export const refreshAll = (): Promise<unknown> => mutate(() => true)

/** A write: call it like the old Convex mutation; open queries refresh after. */
export const useRpc = <N extends ApiName>(name: N): ((args: ApiArgs<N>) => Promise<ApiResult<N>>) =>
  useCallback(
    async (args: ApiArgs<N>): Promise<ApiResult<N>> => {
      try {
        return (await rpc(name, args)) as ApiResult<N>
      } finally {
        void refreshAll()
      }
    },
    [name],
  )

// ── Uploaded covers (app/api/books/[id]/cover — multipart, so not an RPC) ────

const coverCall = async (bookId: string, init: RequestInit): Promise<void> => {
  const res = await fetch(`/api/books/${encodeURIComponent(bookId)}/cover`, init)
  const body = (await res.json().catch(() => ({}))) as { error?: string }
  void refreshAll()
  if (!res.ok) throw new ApiError(body.error ?? "Couldn't save the cover.", res.status)
}

/** Upload an image as the book's own cover (replaces any previous one). */
export const uploadCover = (bookId: string, file: File): Promise<void> => {
  const form = new FormData()
  form.append("file", file)
  return coverCall(bookId, { method: "POST", body: form })
}

/** Revert to the auto-fetched cover. */
export const removeCover = (bookId: string): Promise<void> => coverCall(bookId, { method: "DELETE" })
