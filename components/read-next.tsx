"use client"

import Link from "next/link"
import { useQuery } from "convex/react"
import { ArrowRight, Sparkles } from "lucide-react"
import { api } from "@/convex/_generated/api"
import type { BookWithCover } from "@/lib/types"
import { BookCover } from "@/components/book-cover"
import { Markdown } from "@/components/markdown"

/** The single best thing to pick up next from what you own. One clear decision at
 *  the top of the shelf (low choice-load). Chosen by Claude in the same call as
 *  Recs → Picked for you (convex/picks.ts), so it updates when those do. Hidden
 *  until there's a pick, or once that book is no longer unread on your shelf. */
export function ReadNext({ books }: { books: BookWithCover[] }) {
  const picks = useQuery(api.picks.getPicks)
  const next = picks?.readNext
  const b = next && books.find((book) => book._id === next.bookId)
  if (!next || !b || b.ownership !== "owned" || b.readStatus !== "unread") return null

  return (
    <section aria-label="Read next" className="rounded-3xl border border-lavender bg-card p-4 sm:p-5">
      <div className="mb-3 flex items-center gap-1.5 text-sm font-semibold text-teal">
        <Sparkles className="h-4 w-4" />
        Read next
      </div>
      <Link
        href={`/book/${b._id}`}
        className="group flex items-center gap-4 rounded-2xl p-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal"
      >
        <div className="w-16 shrink-0 sm:w-20">
          <BookCover
            coverUrl={b.coverUrl}
            coverUrlFallback={b.coverUrlFallback}
            title={b.title}
            size="M"
          />
        </div>
        <div className="min-w-0 flex-1">
          <p className="font-display truncate text-lg font-semibold text-ink">{b.title}</p>
          <p className="truncate text-sm text-teal">{b.authors[0] ?? "Unknown author"}</p>
          <Markdown inline className="mt-1 block text-sm text-ink/80">
            {next.reason}
          </Markdown>
        </div>
        <ArrowRight className="h-5 w-5 shrink-0 text-teal transition-transform group-hover:translate-x-0.5" />
      </Link>
    </section>
  )
}
