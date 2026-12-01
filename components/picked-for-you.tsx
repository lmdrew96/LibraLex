"use client"

import { useEffect, useRef, useState } from "react"
import { useAction, useConvexAuth, useQuery } from "convex/react"
import { toast } from "sonner"
import { formatDistanceToNow } from "date-fns"
import { BookHeart, Loader2, RefreshCw } from "lucide-react"
import { api } from "@/convex/_generated/api"
import { userMessage } from "@/lib/errors"
import { EmptyState } from "@/components/empty-state"
import { PickCard } from "@/components/pick-card"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"

/** Recs → "Picked for you": Claude's cached picks (convex/picks.ts). Generated on
 *  the first visit, again shortly after you finish or rate a book, and when you
 *  tap Refresh — never on a plain page load. */
export function PickedForYou() {
  const { isAuthenticated } = useConvexAuth()
  const data = useQuery(api.picks.getPicks)
  const refresh = useAction(api.picks.refreshPicks)
  const [refreshing, setRefreshing] = useState(false)
  const [hidden, setHidden] = useState<Set<string>>(new Set())
  const [firstFailed, setFirstFailed] = useState(false)
  const firstRun = useRef(false)

  // Nothing cached yet: make the first set once (refreshPicks is a no-op when
  // picks already exist, so a double-invoke can't cost a second Claude call).
  useEffect(() => {
    if (!isAuthenticated || data !== null || firstRun.current) return
    firstRun.current = true
    refresh({}).catch((err: unknown) => {
      setFirstFailed(true)
      toast.error(userMessage(err, "Couldn't pick books right now."))
    })
  }, [isAuthenticated, data, refresh])

  const onRefresh = async () => {
    if (refreshing) return
    setRefreshing(true)
    try {
      await refresh({ force: true })
    } catch (err) {
      toast.error(userMessage(err, "Couldn't refresh your picks."))
    } finally {
      setRefreshing(false)
    }
  }

  const busy = refreshing || (data === null && !firstFailed) || data?.generating === true
  const picks = (data?.picks ?? []).filter((p) => !hidden.has(p.title))

  return (
    <section>
      <div className="mb-3 flex items-center justify-between gap-3">
        <h2 className="flex items-center gap-1.5 text-sm font-semibold text-teal">
          <BookHeart className="h-4 w-4" />
          Picked for you
        </h2>
        <Button size="sm" variant="outline" onClick={onRefresh} disabled={busy}>
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
          {busy ? "Picking…" : "Refresh"}
        </Button>
      </div>

      {data?.generatedAt && (
        <p className="-mt-1 mb-3 text-xs text-teal/90">
          Chosen by Claude from what you&apos;ve read, rated and reviewed ·{" "}
          {formatDistanceToNow(data.generatedAt, { addSuffix: true })}
        </p>
      )}

      {data === undefined || (picks.length === 0 && busy) ? (
        <ul className="flex flex-col gap-3" aria-busy="true">
          {[0, 1, 2].map((i) => (
            <li key={i}>
              <Skeleton className="h-36 w-full rounded-[24px]" />
            </li>
          ))}
        </ul>
      ) : picks.length === 0 ? (
        data?.error ? (
          <p className="text-sm text-teal">
            Couldn&apos;t pick books just now. Tap Refresh to try again.
          </p>
        ) : (
          <EmptyState
            icon={BookHeart}
            title="Nothing to go on yet"
            message="Mark a few books read, rate them, or add some to your wishlist, and Claude will pick books that fit."
          />
        )
      ) : (
        <ul className="flex flex-col gap-3">
          {picks.map((pick) => (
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
