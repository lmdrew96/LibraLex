"use client"

import Link from "next/link"
import { useState } from "react"
import { useApi, useRpc } from "@/lib/api"
import { toast } from "sonner"
import { Check, Copy, Heart, Link2, Link2Off, Loader2, Trash2 } from "lucide-react"
import { userMessage } from "@/lib/errors"
import type { BookWithCover } from "@/lib/types"
import { groupEditions } from "@/lib/collapse-editions"
import { AddBookDialog } from "@/components/add-book-dialog"
import { BookCover } from "@/components/book-cover"
import { BookGridSkeleton } from "@/components/book-grid"
import { EmptyState } from "@/components/empty-state"
import { ThriftBooksLink } from "@/components/thriftbooks-link"
import { Button } from "@/components/ui/button"
import { useConfirm } from "@/components/ui/confirm-dialog"

// The Wishlist view of the Shelf page (/?view=wishlist). Was its own /wishlist
// tab until v0.50 folded it into Shelf to fit the nav on phones.
export function WishlistView() {
  const books = useApi("books.listBooks", { ownership: "wishlist" })
  // Show each book once even if two editions were wishlisted; the card's actions
  // apply to every copy in its group. Keep `undefined` distinct so the skeleton
  // still shows.
  const groups = books === undefined ? undefined : groupEditions(books)

  return (
    <>
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <p className="text-teal">Books you want — one tap away from your shelf.</p>
        <ShareWishlist />
      </div>

      {groups === undefined ? (
        <BookGridSkeleton count={6} />
      ) : groups.length === 0 ? (
        <EmptyState
          icon={Heart}
          title="Nothing on the wishlist"
          message="Spotted something you want but don't own yet? Add it here — then promote it the day it's yours."
          action={<AddBookDialog />}
        />
      ) : (
        <ul className="grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
          {groups.map((copies) => (
            <li key={copies[0]._id}>
              <WishlistCard copies={copies} />
            </li>
          ))}
        </ul>
      )}
    </>
  )
}

// The public link (/w/<token>, components/shared-wishlist.tsx): anyone with it can
// see this wishlist and claim gifts without an account. Claims never show here.
function ShareWishlist() {
  const token = useApi("wishlistShare.getToken", {})
  const generate = useRpc("wishlistShare.generateToken")
  const revoke = useRpc("wishlistShare.revokeToken")
  const { confirm, confirmDialog } = useConfirm()
  const [busy, setBusy] = useState(false)

  const shareUrl = (t: string): string => `${window.location.origin}/w/${t}`

  const copy = async (t: string) => {
    try {
      await navigator.clipboard.writeText(shareUrl(t))
      toast.success("Wishlist link copied.")
    } catch {
      toast.error("Couldn't copy the link. Try again.")
    }
  }

  const onCreate = async () => {
    setBusy(true)
    try {
      const t = await generate({})
      // Safari may refuse a clipboard write this long after the tap; the Copy
      // button that appears next works either way.
      try {
        await navigator.clipboard.writeText(shareUrl(t))
        toast.success("Your wishlist link is copied — send it to anyone.")
      } catch {
        toast.success("Your wishlist link is ready — tap “Copy share link”.")
      }
    } catch (e) {
      toast.error(userMessage(e, "Couldn't create a link."))
    } finally {
      setBusy(false)
    }
  }

  const onStop = async () => {
    if (
      !(await confirm({
        title: "Stop sharing your wishlist?",
        message: "The link stops working for everyone who has it. Sharing again makes a new link.",
        confirmLabel: "Stop sharing",
        destructive: true,
      }))
    )
      return
    setBusy(true)
    try {
      await revoke({})
      toast.success("Your wishlist isn't shared anymore.")
    } catch {
      toast.error("Couldn't turn off the link. Try again.")
    } finally {
      setBusy(false)
    }
  }

  if (token === undefined) return null
  return (
    <div className="flex flex-wrap items-center gap-2">
      {token === null ? (
        <Button size="sm" variant="outline" disabled={busy} onClick={onCreate}>
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Link2 className="h-4 w-4" />}
          Share wishlist
        </Button>
      ) : (
        <>
          <Button size="sm" variant="outline" onClick={() => copy(token)}>
            <Copy className="h-4 w-4" />
            Copy share link
          </Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={onStop} aria-label="Stop sharing wishlist">
            <Link2Off className="h-4 w-4" />
            Stop sharing
          </Button>
        </>
      )}
      {confirmDialog}
    </div>
  )
}

// `copies` is one book's wishlisted editions, best first. "I got this" promotes
// the best one and drops the rest (so no duplicate lands on the shelf); Remove
// drops them all — otherwise an old duplicate reappears.
function WishlistCard({ copies }: { copies: BookWithCover[] }) {
  const [book, ...extras] = copies
  const updateBook = useRpc("books.updateBook")
  const deleteBook = useRpc("books.deleteBook")
  const { confirm, confirmDialog } = useConfirm()

  const promote = async () => {
    try {
      await updateBook({ id: book._id, patch: { ownership: "owned" } })
      await Promise.all(extras.map((c) => deleteBook({ id: c._id })))
      toast.success(`“${book.title}” is on your shelf. Happy reading! 📚`)
    } catch {
      toast.error("Couldn't move it. Try again.")
    }
  }

  const remove = async () => {
    if (
      !(await confirm({
        title: `Remove “${book.title}”?`,
        message: "This takes it off your wishlist.",
        confirmLabel: "Remove",
        destructive: true,
      }))
    )
      return
    try {
      await Promise.all(copies.map((c) => deleteBook({ id: c._id })))
      toast.success("Removed from wishlist.")
    } catch {
      toast.error("Couldn't remove it. Try again.")
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <Link
        href={`/book/${book._id}`}
        className="rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
      >
        <BookCover coverUrl={book.coverUrl} coverUrlFallback={book.coverUrlFallback} title={book.title} size="M" />
      </Link>
      <div className="min-w-0">
        <p className="font-display truncate text-sm font-medium text-ink">{book.title}</p>
        <p className="truncate text-xs text-teal">{book.authors[0] ?? "Unknown author"}</p>
      </div>
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center gap-1.5">
          <Button size="sm" variant="primary" className="flex-1" onClick={promote}>
            <Check className="h-4 w-4" />
            I got this
          </Button>
          <button
            onClick={remove}
            aria-label={`Remove ${book.title} from wishlist`}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-teal transition-colors hover:bg-lavender focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal"
          >
            <Trash2 className="h-4 w-4" />
          </button>
        </div>
        <ThriftBooksLink book={book} label="ThriftBooks" className="w-full" />
      </div>
      {confirmDialog}
    </div>
  )
}
