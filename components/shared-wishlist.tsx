"use client"

import { useEffect, useState } from "react"
import Link from "next/link"
import { toast } from "sonner"
import { Gift, Heart, Loader2, Undo2 } from "lucide-react"
import type { SharedWishlist, SharedWishlistBook } from "@/lib/server/wishlist-share"
import { cn } from "@/lib/utils"
import { BookCover } from "@/components/book-cover"
import { EmptyState } from "@/components/empty-state"
import { ThemeQuickToggle } from "@/components/theme-toggle"
import { ThriftBooksLink } from "@/components/thriftbooks-link"
import { Button } from "@/components/ui/button"

// The /w/<token> page body. Visitors have no account, so "this is my claim" lives
// in localStorage: bookId → the undo secret the server handed back. Clearing site
// data just means they can't undo; the claim itself stays.

type MyClaims = Record<string, string>

const storageKey = (token: string): string => `libralex-claims:${token}`

const readMyClaims = (token: string): MyClaims => {
  try {
    return JSON.parse(localStorage.getItem(storageKey(token)) ?? "{}") as MyClaims
  } catch {
    return {}
  }
}

const writeMyClaims = (token: string, claims: MyClaims): void => {
  try {
    localStorage.setItem(storageKey(token), JSON.stringify(claims))
  } catch (err) {
    console.error("couldn't save claim locally", err)
  }
}

const post = async <T,>(token: string, body: unknown): Promise<T> => {
  const res = await fetch(`/api/wishlist/${encodeURIComponent(token)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
  const json = (await res.json().catch(() => ({}))) as { data?: T; error?: string }
  if (!res.ok) throw new Error(json.error ?? "Something went wrong.")
  return json.data as T
}

export function SharedWishlistView({ token, data }: { token: string; data: SharedWishlist | null }) {
  const [books, setBooks] = useState<SharedWishlistBook[]>(data?.books ?? [])
  const [mine, setMine] = useState<MyClaims>({})
  const [busyId, setBusyId] = useState<string | null>(null)

  useEffect(() => setMine(readMyClaims(token)), [token])

  const saveMine = (next: MyClaims) => {
    setMine(next)
    writeMyClaims(token, next)
  }

  const setClaimed = (id: string, claimed: boolean) =>
    setBooks((bs) => bs.map((b) => (b.id === id ? { ...b, claimed } : b)))

  const claim = async (book: SharedWishlistBook) => {
    setBusyId(book.id)
    try {
      const { secret } = await post<{ secret: string }>(token, { action: "claim", bookId: book.id })
      saveMine({ ...mine, [book.id]: secret })
      setClaimed(book.id, true)
      toast.success(`You're getting “${book.title}”. ${data?.ownerName ?? "They"} won't see it.`)
    } catch (err) {
      const message = err instanceof Error ? err.message : "Couldn't save that. Try again."
      // Lost a race: show it as taken.
      if (message.startsWith("Someone's already")) setClaimed(book.id, true)
      toast.error(message)
    } finally {
      setBusyId(null)
    }
  }

  const unclaim = async (book: SharedWishlistBook) => {
    const secret = mine[book.id]
    if (!secret) return
    setBusyId(book.id)
    try {
      await post(token, { action: "unclaim", secret })
      const { [book.id]: _dropped, ...rest } = mine
      saveMine(rest)
      setClaimed(book.id, false)
      toast.success("Undone — it's up for grabs again.")
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't undo. Try again.")
    } finally {
      setBusyId(null)
    }
  }

  return (
    <div className="min-h-dvh bg-surface">
      <header className="border-b border-lavender">
        <div className="mx-auto flex max-w-5xl items-center justify-between px-4 py-3">
          <Link href="/" className="font-display text-2xl text-brass">
            LibraLex
          </Link>
          <ThemeQuickToggle />
        </div>
      </header>

      <main className="mx-auto max-w-5xl px-4 py-6">
        {data === null ? (
          <EmptyState
            icon={Heart}
            title="This wishlist isn't shared anymore"
            message="The link was turned off or replaced. Ask its owner for a fresh one."
          />
        ) : (
          <>
            <h1 className="font-display text-3xl text-brass">{data.ownerName}’s wishlist</h1>
            <p className="mb-5 mt-1 max-w-prose text-teal">
              {data.isOwner
                ? "This is what people with your link see. Gift claims are hidden from you, so surprises stay surprises."
                : `Getting one as a gift? Tap “I’ll get this” so nobody doubles up. ${data.ownerName} won’t see what’s been claimed.`}
            </p>

            {books.length === 0 ? (
              <EmptyState
                icon={Heart}
                title="Nothing on the wishlist yet"
                message={data.isOwner ? "Add books to your wishlist and they'll show up here." : "Check back later."}
              />
            ) : (
              <ul className="grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
                {books.map((book) => (
                  <li key={book.id}>
                    <SharedCard
                      book={book}
                      showClaims={!data.isOwner}
                      isMine={Boolean(mine[book.id])}
                      busy={busyId === book.id}
                      onClaim={() => claim(book)}
                      onUnclaim={() => unclaim(book)}
                    />
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </main>
    </div>
  )
}

function SharedCard({
  book,
  showClaims,
  isMine,
  busy,
  onClaim,
  onUnclaim,
}: {
  book: SharedWishlistBook
  showClaims: boolean
  isMine: boolean
  busy: boolean
  onClaim: () => void
  onUnclaim: () => void
}) {
  const takenByOther = showClaims && book.claimed && !isMine
  return (
    <div className="flex flex-col gap-2">
      <div className={cn(takenByOther && "opacity-50")}>
        <BookCover coverUrl={book.coverUrl} coverUrlFallback={book.coverUrlFallback} title={book.title} size="M" />
      </div>
      <div className="min-w-0">
        <p className="font-display truncate text-sm font-medium text-ink">{book.title}</p>
        <p className="truncate text-xs text-teal">{book.authors[0] ?? "Unknown author"}</p>
      </div>
      {showClaims && (
        <div className="flex flex-col gap-1.5">
          {isMine && book.claimed ? (
            <>
              <p className="flex items-center gap-1.5 text-sm font-medium text-green">
                <Gift className="h-4 w-4 shrink-0" />
                You’re getting this
              </p>
              <Button size="sm" variant="outline" disabled={busy} onClick={onUnclaim}>
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Undo2 className="h-4 w-4" />}
                Undo
              </Button>
            </>
          ) : book.claimed ? (
            <p className="flex items-center gap-1.5 text-sm text-teal">
              <Gift className="h-4 w-4 shrink-0" />
              Someone’s getting this
            </p>
          ) : (
            <Button size="sm" variant="primary" disabled={busy} onClick={onClaim}>
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Gift className="h-4 w-4" />}
              I’ll get this
            </Button>
          )}
          {!takenByOther && <ThriftBooksLink book={book} label="ThriftBooks" className="w-full" />}
        </div>
      )}
    </div>
  )
}
