"use client"

import { use, useMemo } from "react"
import Link from "next/link"
import { useQuery } from "convex/react"
import { BookMarked } from "lucide-react"
import { api } from "@/convex/_generated/api"
import type { ReadStatus } from "@/lib/types"
import { useUrlParam } from "@/lib/use-url-param"
import { cn } from "@/lib/utils"
import { AppShell } from "@/components/app-shell"
import { AddBookDialog } from "@/components/add-book-dialog"
import { BookGrid, BookGridSkeleton } from "@/components/book-grid"
import { EmptyState } from "@/components/empty-state"
import { ReadNext } from "@/components/read-next"
import { GettingStarted } from "@/components/getting-started"
import { HistoryView } from "@/components/history-view"
import { WishlistView } from "@/components/wishlist-view"

// Shelf holds every "my books" view — Owned, Wishlist, History — so the top nav
// fits a phone. The view lives in the URL (?view=) so the old /wishlist and
// /history routes can redirect straight to it and Back works as expected. Filter,
// sort and the History tab live there too (?status=, ?sort=, ?tab=), so Back from
// a book page returns to exactly the list you left.
type View = "owned" | "wishlist" | "history"
const VIEWS: { key: View; label: string; href: string }[] = [
  { key: "owned", label: "Owned", href: "/" },
  { key: "wishlist", label: "Wishlist", href: "/?view=wishlist" },
  { key: "history", label: "History", href: "/?view=history" },
]
const toView = (raw: string | string[] | undefined): View =>
  raw === "wishlist" || raw === "history" ? raw : "owned"

type Filter = "all" | ReadStatus
type Sort = "added" | "title" | "author"

const FILTER_KEYS = ["all", "unread", "reading", "read"] as const satisfies readonly Filter[]
const SORT_KEYS = ["added", "title", "author"] as const satisfies readonly Sort[]

const FILTERS: { key: Filter; label: string }[] = [
  { key: "all", label: "All" },
  { key: "unread", label: "Unread" },
  { key: "reading", label: "Reading" },
  { key: "read", label: "Read" },
]

const SORTS: { key: Sort; label: string }[] = [
  { key: "added", label: "Recently added" },
  { key: "title", label: "Title" },
  { key: "author", label: "Author" },
]

export default function ShelfPage({
  searchParams,
}: {
  searchParams: Promise<{ view?: string | string[] }>
}) {
  const view = toView(use(searchParams).view)

  return (
    <AppShell>
      {/* Every other page has a visible title; the shelf leads with its books, so
          its page heading is for screen readers and the document outline. */}
      <h1 className="sr-only">Your shelf</h1>
      <nav aria-label="Shelf views" className="mb-5 inline-flex rounded-full border border-lavender bg-card p-1">
        {VIEWS.map((v) => (
          <Link
            key={v.key}
            href={v.href}
            scroll={false}
            aria-current={view === v.key ? "page" : undefined}
            className={cn(
              "rounded-full px-4 py-1.5 text-sm pointer-coarse:py-3 font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal",
              view === v.key ? "bg-accent text-on-accent" : "text-ink/85 hover:bg-lavender/50",
            )}
          >
            {v.label}
          </Link>
        ))}
      </nav>
      {view === "wishlist" ? <WishlistView /> : view === "history" ? <HistoryView /> : <OwnedView />}
    </AppShell>
  )
}

function OwnedView() {
  const books = useQuery(api.books.listBooks, { ownership: "owned" })
  // Whole library (any shelf) feeds the "Read next" card's taste profile, and
  // tells an empty Owned shelf apart from a brand-new account.
  const allBooks = useQuery(api.books.listBooks, {})
  const [filter, setFilter] = useUrlParam<Filter>("status", FILTER_KEYS, "all")
  const [sort, setSort] = useUrlParam<Sort>("sort", SORT_KEYS, "added")

  const shown = useMemo(() => {
    if (!books) return []
    const list = filter === "all" ? books : books.filter((b) => b.readStatus === filter)
    if (sort === "title") return [...list].sort((a, b) => a.title.localeCompare(b.title))
    if (sort === "author")
      return [...list].sort((a, b) => (a.authors[0] ?? "").localeCompare(b.authors[0] ?? ""))
    return list // "added" — query already returns newest-first
  }, [books, filter, sort])

  return (
    <div className="flex flex-col gap-6">
      <GettingStarted />
      {books === undefined ? (
        <BookGridSkeleton />
      ) : books.length === 0 ? (
        <OwnedEmpty otherBooks={allBooks?.length ?? 0} />
      ) : (
        <div className="flex flex-col gap-6">
          {allBooks && allBooks.length > 0 && <ReadNext books={allBooks} />}

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap gap-2" role="group" aria-label="Filter shelf by reading status">
              {FILTERS.map(({ key, label }) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setFilter(key)}
                  aria-pressed={filter === key}
                  className={cn(
                    "rounded-full px-4 py-1.5 text-sm pointer-coarse:py-3 font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal",
                    filter === key
                      ? "bg-accent text-on-accent"
                      : "bg-lavender/50 text-ink hover:bg-lavender",
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
            <label className="flex items-center gap-2 text-sm text-teal">
              Sort
              <select
                value={sort}
                onChange={(e) => setSort(e.target.value as Sort)}
                className="rounded-full border border-lavender bg-card px-3 py-1.5 text-ink focus:border-teal focus:outline-none"
              >
                {SORTS.map(({ key, label }) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {shown.length === 0 ? (
            <p className="py-12 text-center text-teal">
              No {filter} books yet.
            </p>
          ) : (
            <BookGrid books={shown} />
          )}
        </div>
      )}
    </div>
  )
}

// No owned books. A brand-new account gets the welcome; someone with books on
// Wishlist or History is told where those are instead of "your shelf is empty".
function OwnedEmpty({ otherBooks }: { otherBooks: number }) {
  if (otherBooks === 0) {
    return (
      <EmptyState
        icon={BookMarked}
        title="Your shelf is empty"
        message="Add the books you own and watch your shelf fill up. Search pulls in covers and details automatically."
        action={<AddBookDialog />}
      />
    )
  }
  return (
    <EmptyState
      icon={BookMarked}
      title="No owned books yet"
      message={`This view shows books you own. Your ${otherBooks === 1 ? "other book is" : `${otherBooks} other books are`} under Wishlist and History.`}
      action={<AddBookDialog />}
    />
  )
}
