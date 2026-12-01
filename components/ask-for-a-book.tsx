"use client"

import { useState, type FormEvent } from "react"
import Link from "next/link"
import { useAction } from "convex/react"
import { Search, Sparkles } from "lucide-react"
import { api } from "@/convex/_generated/api"
import type { Pick } from "@/convex/picks"
import { userMessage } from "@/lib/errors"
import { PickCard } from "@/components/pick-card"
import { Skeleton } from "@/components/ui/skeleton"

/** Free-text "Ask for a book": a mood, theme or vibe, answered by Claude from the
 *  reader's own shelf (convex/picks.ts askForBook — the same path as Picked for
 *  you, with the request leading). Explicit submit: each ask is a Claude call.
 *  Books already on the shelf or marked "not interested" are filtered server-side. */
export function AskForABook() {
  const ask = useAction(api.picks.askForBook)
  const [query, setQuery] = useState("")
  const [asking, setAsking] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [askedFor, setAskedFor] = useState<string | null>(null)
  const [results, setResults] = useState<Pick[]>([])
  const [hidden, setHidden] = useState<Set<string>>(new Set())

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    const trimmed = query.trim()
    if (!trimmed || asking) return
    setAsking(true)
    setError(null)
    try {
      setResults(await ask({ query: trimmed }))
      setHidden(new Set())
      setAskedFor(trimmed)
    } catch (err) {
      setError(userMessage(err, "Couldn't get suggestions right now. Try again in a minute."))
    } finally {
      setAsking(false)
    }
  }

  const visible = results.filter((r) => !hidden.has(r.title))

  return (
    <section id="ask" className="scroll-mt-32">
      <h2 className="mb-3 flex items-center gap-1.5 text-sm font-semibold text-teal">
        <Sparkles className="h-4 w-4" />
        Ask for a book
      </h2>
      <p className="-mt-1 mb-3 text-sm text-teal">
        Describe a mood, theme or vibe, not a title. Looking for a specific book?{" "}
        <Link href="/search" className="font-medium text-ink underline underline-offset-4 hover:text-teal">
          Use Search
        </Link>
        .
      </p>

      <form onSubmit={submit} className="relative mb-4">
        <Search className="pointer-events-none absolute left-4 top-1/2 h-5 w-5 -translate-y-1/2 text-teal" />
        <input
          type="text"
          aria-label="Describe the kind of book you want"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Something atmospheric and slow…"
          className="h-12 w-full rounded-full border border-lavender bg-card pl-12 pr-24 text-base text-ink placeholder:text-teal/90 focus:border-teal focus:outline-none focus:ring-2 focus:ring-teal/30"
        />
        <button
          type="submit"
          disabled={!query.trim() || asking}
          className="absolute right-2 top-1/2 h-9 -translate-y-1/2 rounded-full bg-accent px-4 text-sm font-medium text-on-accent transition-opacity disabled:opacity-40"
        >
          {asking ? "Asking…" : "Ask"}
        </button>
      </form>

      {asking && (
        <ul className="flex flex-col gap-3" aria-busy="true">
          {[0, 1].map((i) => (
            <li key={i}>
              <Skeleton className="h-36 w-full rounded-[24px]" />
            </li>
          ))}
        </ul>
      )}

      {!asking && error && <p className="text-sm text-[var(--color-overdue)]">{error}</p>}

      {!asking && !error && askedFor && visible.length === 0 && (
        <p className="text-sm text-teal">Nothing new came back for “{askedFor}”. Try describing it another way.</p>
      )}

      {!asking && visible.length > 0 && (
        <ul className="flex flex-col gap-3">
          {visible.map((pick) => (
            <li key={pick.title}>
              <PickCard
                pick={pick}
                onHide={(h) =>
                  setHidden((prev) => {
                    const next = new Set(prev)
                    if (h) next.add(pick.title)
                    else next.delete(pick.title)
                    return next
                  })
                }
              />
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
