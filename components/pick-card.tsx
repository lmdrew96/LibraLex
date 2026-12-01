"use client"

import { useState } from "react"
import { useRpc } from "@/lib/api"
import { toast } from "sonner"
import { Check, EyeOff, Heart } from "lucide-react"
import type { Pick } from "@/lib/server/picks"
import { addResultMessage } from "@/lib/add-result"
import { bookKey } from "@/lib/book-key"
import { bookArgs } from "@/lib/enrich-on-add"
import { undoToast } from "@/lib/undo-toast"
import { BookCover } from "@/components/book-cover"
import { BookInfoDialog } from "@/components/book-info-dialog"
import { Markdown } from "@/components/markdown"
import { Button } from "@/components/ui/button"

/** One Claude pick (Recs → Picked for you, Ask for a book): cover, title, the
 *  reason tied to the reader's own books, and the act-on-it buttons. The cover
 *  and title open the book's details; the book isn't on the shelf yet, so there's
 *  no book page to go to. */
export function PickCard({ pick, onHide }: { pick: Pick; onHide?: (hidden: boolean) => void }) {
  const addBook = useRpc("books.addBook")
  const dismiss = useRpc("picks.dismissPick")
  const [added, setAdded] = useState<"owned" | "wishlist" | null>(null)
  const [busy, setBusy] = useState(false)
  const author = pick.authors[0] ?? "Unknown author"

  const add = async (ownership: "owned" | "wishlist") => {
    if (busy || added) return
    setBusy(true)
    try {
      const result = await addBook({ ...bookArgs(pick), ownership })
      setAdded(ownership)
      toast.success(
        addResultMessage(result, `Added “${pick.title}” to your ${ownership === "owned" ? "shelf" : "wishlist"}.`),
      )
      // It's on the shelf now, so it's no longer a pick: drop it from the list.
      onHide?.(true)
    } catch {
      toast.error("Couldn't add that book.")
    } finally {
      setBusy(false)
    }
  }

  const notInterested = (): void => {
    onHide?.(true)
    undoToast({
      message: `You won't see “${pick.title}” again.`,
      commit: () => dismiss({ key: bookKey(pick) }),
      onUndo: () => onHide?.(false),
      errorMessage: "Couldn't hide that book.",
    })
  }

  const actions = (
    <div className="flex flex-wrap gap-2">
      <Button size="sm" disabled={busy || added !== null} onClick={() => add("wishlist")}>
        {added === "wishlist" ? <Check className="h-4 w-4" /> : <Heart className="h-4 w-4" />}
        {added === "wishlist" ? "On your wishlist" : "Want to read"}
      </Button>
      <Button size="sm" variant="outline" disabled={busy || added !== null} onClick={() => add("owned")}>
        {added === "owned" ? "On your shelf" : "I own it"}
      </Button>
    </div>
  )

  return (
    <article className="flex gap-4 rounded-[24px] border border-lavender bg-card p-4">
      <BookInfoDialog
        book={pick}
        headerExtra={<Markdown inline className="text-sm text-ink">{pick.reason}</Markdown>}
        footer={actions}
        trigger={
          <button
            type="button"
            aria-label={`${pick.title} by ${author} — details`}
            className="w-20 shrink-0 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal"
          >
            <BookCover coverUrlFallback={pick.coverUrlFallback} title={pick.title} size="M" />
          </button>
        }
      />
      <div className="min-w-0 flex-1">
        <h3 className="font-display text-lg leading-tight">{pick.title}</h3>
        <p className="text-sm text-teal">
          {author}
          {pick.firstPublishYear ? ` · ${pick.firstPublishYear}` : ""}
        </p>
        <Markdown inline className="mt-2 block text-sm text-ink/90">
          {pick.reason}
        </Markdown>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {actions}
          {onHide && (
            <button
              type="button"
              onClick={notInterested}
              className="inline-flex items-center gap-1 px-2 py-2 text-sm text-teal hover:underline"
            >
              <EyeOff className="h-4 w-4" />
              Not interested
            </button>
          )}
        </div>
      </div>
    </article>
  )
}
