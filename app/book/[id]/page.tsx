"use client"

import { use, useRef, useState } from "react"
import { useRouter } from "next/navigation"
import Link from "next/link"
import { useAction, useConvexAuth, useMutation, useQuery } from "convex/react"
import { toast } from "sonner"
import { ArrowLeft, ImagePlus, Loader2, RefreshCw, Share2, Star, Trash2 } from "lucide-react"
import { api } from "@/convex/_generated/api"
import type { CatalogCorrection } from "@/convex/catalogCorrection"
import type { Id } from "@/convex/_generated/dataModel"
import type { BookInfo as BookInfoData, BookWithCover, Ownership, ReadStatus } from "@/lib/types"
import { OWNERSHIP_LABELS, READ_STATUS_LABELS } from "@/lib/types"
import { finishDateInputValue, fromDateInput, toDateInput } from "@/lib/dates"
import { useBookInfo } from "@/lib/use-book-info"
import { cn } from "@/lib/utils"
import { AppShell } from "@/components/app-shell"
import { BookCover } from "@/components/book-cover"
import { BookInfo } from "@/components/book-info"
import { DiscoverPicks } from "@/components/discover-picks"
import { FriendPicks } from "@/components/friend-picks"
import { MoreLikeThis } from "@/components/more-like-this"
import { RatingsSummary } from "@/components/ratings-summary"
import { RecommendDialog } from "@/components/recommend-dialog"
import { ThriftBooksLink } from "@/components/thriftbooks-link"
import { Button } from "@/components/ui/button"
import { useConfirm } from "@/components/ui/confirm-dialog"
import { Skeleton } from "@/components/ui/skeleton"

const READ_STATUSES: ReadStatus[] = ["unread", "reading", "read"]
const OWNERSHIPS: Ownership[] = ["owned", "wishlist", "none"]

export default function BookDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params)
  // Skip until Convex has the Clerk token: unauthenticated, getBook returns null,
  // which would flash "This book isn't here anymore" before the real page.
  const { isAuthenticated } = useConvexAuth()
  const book = useQuery(api.books.getBook, isAuthenticated ? { id: id as Id<"books"> } : "skip")
  // Whole library for the "More like this" nearest-neighbour comparison.
  const allBooks = useQuery(api.books.listBooks, {})
  // Anonymous cross-user average for this title — keyed by the same identity the
  // recommender dedupes on. Skips until the book (its workKey/isbn) has loaded.
  const community = useQuery(
    api.books.communityRating,
    book ? { workKey: book.workKey, isbn: book.isbn } : "skip",
  )

  const updateBook = useMutation(api.books.updateBook)
  const deleteBook = useMutation(api.books.deleteBook)
  const refetch = useAction(api.books.refetchMetadata)
  const router = useRouter()
  const { confirm, confirmDialog } = useConfirm()

  const [review, setReview] = useState<string | null>(null)
  const [refetching, setRefetching] = useState(false)
  // The catalog's title/authors from an ISBN-exact re-fetch, when they disagree
  // with what's saved. Shown as an offer; nothing changes unless accepted.
  const [correction, setCorrection] = useState<CatalogCorrection | null>(null)

  // Prefer the cached enrichment (zero external calls). Fall back to an on-demand
  // fetch only when those fields aren't populated yet — an older record before the
  // backfill, or a just-added book still mid-enrich. The hook no-ops on an empty
  // title, so a cached book makes no request.
  const hasCachedInfo = Boolean(book?.description || book?.subjects?.length)
  const { data: fetchedInfo, loading: fetchedLoading } = useBookInfo({
    title: hasCachedInfo ? "" : (book?.title ?? ""),
    author: hasCachedInfo ? undefined : book?.authors?.[0],
    isbn: hasCachedInfo ? undefined : book?.isbn,
  })

  // Re-fetch metadata on demand: re-run the server-side enrich for this book. The
  // only path that hits external sources from the detail view — normal opens read
  // the cached fields below with zero calls. The live query picks up the result.
  const refetchMetadata = async () => {
    if (!book || refetching) return
    setRefetching(true)
    try {
      const { updated, matched, correction: offer } = await refetch({ id: book._id })
      setCorrection(offer)
      if (updated) toast.success("Metadata refreshed.")
      else if (offer) toast("The catalog lists this book differently — see below.")
      else if (matched) toast("Already up to date — the catalogs have nothing new for this book.")
      else toast("Couldn't find this book in Google Books or Open Library (or they're unreachable right now).")
    } catch {
      toast.error("Couldn't refresh metadata.")
    } finally {
      setRefetching(false)
    }
  }

  const acceptCorrection = async () => {
    if (!book || !correction) return
    try {
      await updateBook({ id: book._id, patch: { title: correction.title, authors: correction.authors } })
      setCorrection(null)
      toast.success("Updated from the catalog.")
    } catch {
      toast.error("Couldn't update the book.")
    }
  }

  if (book === undefined) {
    return (
      <AppShell>
        <div className="flex flex-col gap-6 sm:flex-row">
          <Skeleton className="aspect-[2/3] w-44 shrink-0" />
          <div className="flex-1 space-y-4 pt-2">
            <Skeleton className="h-8 w-2/3 rounded" />
            <Skeleton className="h-5 w-1/3 rounded" />
            <Skeleton className="h-24 w-full rounded-2xl" />
          </div>
        </div>
      </AppShell>
    )
  }

  if (book === null) {
    return (
      <AppShell>
        <div className="py-16 text-center">
          <p className="text-teal">This book isn&apos;t here anymore.</p>
          <Link href="/" className="mt-3 inline-block font-medium text-teal underline">
            Back to your shelf
          </Link>
        </div>
      </AppShell>
    )
  }

  const reviewValue = review ?? book.review ?? ""

  const setStatus = async (status: ReadStatus) => {
    if (status === book.readStatus) return
    try {
      await updateBook({ id: book._id, patch: { readStatus: status } })
      toast.success(`Marked ${READ_STATUS_LABELS[status].toLowerCase()}.`)
    } catch {
      toast.error("Couldn't update status.")
    }
  }

  const setRating = async (n: number | null) => {
    try {
      await updateBook({ id: book._id, patch: { rating: n } })
    } catch {
      toast.error("Couldn't save rating.")
    }
  }

  // Finish date for a read book. A picked date is stored as LOCAL midnight of that
  // day (see lib/dates), so it counts in the year you actually finished
  // it; null is "don't remember" (counts all-time, not this year).
  const setFinishedAt = async (ms: number | null) => {
    try {
      await updateBook({ id: book._id, patch: { finishedAt: ms } })
      toast.success(ms === null ? "Finish date cleared." : "Finish date saved.")
    } catch {
      toast.error("Couldn't update the finish date.")
    }
  }

  const saveReview = async () => {
    if (reviewValue === (book.review ?? "")) return
    try {
      await updateBook({ id: book._id, patch: { review: reviewValue } })
      toast.success("Review saved.")
    } catch {
      toast.error("Couldn't save review.")
    }
  }

  const changeOwnership = async (next: Ownership) => {
    if (next === book.ownership) return
    try {
      if (next === "none") {
        // "Don't own" books live in History by read status, so an unread book
        // must become read or it would vanish from every list. A book you're
        // mid-way through stays "reading".
        const readStatus = book.readStatus === "unread" ? "read" : book.readStatus
        await updateBook({ id: book._id, patch: { ownership: next, readStatus } })
        toast.success(
          readStatus === "reading"
            ? "Moved to Don't own — it's still on your Reading list."
            : "Moved to Don't own and marked read — find it under History → Read.",
        )
      } else {
        await updateBook({ id: book._id, patch: { ownership: next } })
        toast.success(`Moved to ${OWNERSHIP_LABELS[next].toLowerCase()}.`)
      }
    } catch {
      toast.error("Couldn't change shelf.")
    }
  }

  const remove = async () => {
    if (
      !(await confirm({
        title: `Delete “${book.title}”?`,
        message: "This removes it from your library for good — it can't be undone.",
        confirmLabel: "Delete",
        destructive: true,
      }))
    )
      return
    try {
      await deleteBook({ id: book._id })
      toast.success("Deleted.")
      router.push("/")
    } catch {
      toast.error("Couldn't delete it.")
    }
  }

  return (
    <AppShell>
      <button
        onClick={() => router.back()}
        className="mb-4 inline-flex items-center gap-1 text-sm text-teal hover:underline pointer-coarse:min-h-11"
      >
        <ArrowLeft className="h-4 w-4" />
        Back
      </button>

      <div className="flex flex-col gap-6 sm:flex-row sm:gap-8">
        <div className="mx-auto w-44 shrink-0 sm:mx-0">
          <BookCover
            coverUrl={book.coverUrl}
            coverUrlFallback={book.coverUrlFallback}
            title={book.title}
            size="L"
          />
          <CoverControls book={book} />
        </div>

        <div className="min-w-0 flex-1">
          <h1 className="text-3xl font-semibold">{book.title}</h1>
          <p className="mt-1 text-lg text-teal">
            {book.authors.length > 0
              ? book.authors.map((a, i) => (
                  <span key={`${a}-${i}`}>
                    {i > 0 && ", "}
                    <Link
                      href={`/author/${encodeURIComponent(a)}`}
                      className="underline-offset-2 hover:text-ink hover:underline"
                    >
                      {a}
                    </Link>
                  </span>
                ))
              : "Unknown author"}
          </p>

          <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm text-teal">
            {book.firstPublishYear && <span>{book.firstPublishYear}</span>}
            {book.pageCount && <span>{book.pageCount} pages</span>}
            {book.isbn && <span className="font-mono text-xs">ISBN {book.isbn}</span>}
          </div>

          <RatingsSummary
            googleAverage={book.averageRating}
            googleCount={book.ratingsCount}
            communityAverage={community?.average}
            communityCount={community?.count}
          />

          <div className="mt-4 flex flex-wrap gap-2">
            <RecommendDialog
              book={book}
              trigger={
                <Button variant="outline" size="sm">
                  <Share2 className="h-4 w-4" />
                  Recommend to a friend
                </Button>
              }
            />
            <ThriftBooksLink book={book} />
          </div>

          {/* Read status */}
          <section className="mt-6">
            <h2 className="mb-2 text-sm font-semibold text-teal">Status</h2>
            <Segmented
              // Unread isn't offered for Don't own — it would drop the book off every list.
              options={READ_STATUSES.filter((s) => book.ownership !== "none" || s !== "unread").map((s) => ({
                value: s,
                label: READ_STATUS_LABELS[s],
              }))}
              value={book.readStatus}
              onChange={(v) => setStatus(v as ReadStatus)}
              label="Reading status"
            />
            {/* Finish date — only meaningful once a book is read. Drives the
                "read this year" stats; "Don't remember" leaves it undated. */}
            {book.readStatus === "read" && (
              <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm">
                <label htmlFor="finished-on" className="font-medium text-teal">
                  Finished
                </label>
                <input
                  id="finished-on"
                  type="date"
                  max={toDateInput(Date.now())}
                  value={
                    book.finishedAt !== undefined
                      ? finishDateInputValue(book.finishedAt)
                      : ""
                  }
                  onChange={(e) =>
                    setFinishedAt(e.target.value ? fromDateInput(e.target.value) : null)
                  }
                  className="rounded-xl border border-lavender bg-card px-2.5 py-1 text-ink focus:border-teal focus:outline-none focus:ring-2 focus:ring-teal/20"
                />
                {book.finishedAt !== undefined ? (
                  <button
                    onClick={() => setFinishedAt(null)}
                    className="text-xs text-teal hover:underline pointer-coarse:py-3"
                  >
                    Don&apos;t remember
                  </button>
                ) : (
                  <span className="text-xs text-teal/80">
                    Undated — counts all-time, not this year.
                  </span>
                )}
              </div>
            )}
          </section>

          {/* Rating */}
          <section className="mt-5">
            <h2 className="mb-2 text-sm font-semibold text-teal">Your rating</h2>
            <div
              role="group"
              aria-label={book.rating ? `Your rating: ${book.rating} of 5` : "Your rating: not rated"}
              className="flex items-center gap-1"
            >
              {[1, 2, 3, 4, 5].map((n) => (
                <button
                  key={n}
                  onClick={() => setRating(n)}
                  aria-label={`Rate ${n} star${n === 1 ? "" : "s"}`}
                  aria-pressed={book.rating !== undefined && n <= book.rating}
                  className="rounded-full p-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal"
                >
                  <Star
                    className={cn(
                      "h-7 w-7 transition-colors",
                      book.rating && n <= book.rating
                        ? "fill-gold text-gold"
                        : "fill-transparent text-teal/70",
                    )}
                  />
                </button>
              ))}
              {book.rating !== undefined && (
                <button
                  onClick={() => setRating(null)}
                  className="ml-2 px-2 py-3 text-sm text-teal hover:underline"
                >
                  Clear
                </button>
              )}
            </div>
          </section>

          {/* Review */}
          <section className="mt-5">
            <h2 className="mb-2 text-sm font-semibold text-teal">Review</h2>
            <textarea
              aria-label="Your review"
              value={reviewValue}
              onChange={(e) => setReview(e.target.value)}
              onBlur={saveReview}
              placeholder="A few words for future you…"
              rows={4}
              className="w-full rounded-2xl border border-lavender bg-card p-3 text-ink placeholder:text-teal/90 focus:border-teal focus:outline-none focus:ring-2 focus:ring-teal/20"
            />
            <p className="mt-1 text-xs text-teal/90">Saves when you click away.</p>
          </section>

          {/* Ownership */}
          <section className="mt-5">
            <h2 className="mb-2 text-sm font-semibold text-teal">Shelf</h2>
            <Segmented
              options={OWNERSHIPS.map((o) => ({ value: o, label: OWNERSHIP_LABELS[o] }))}
              value={book.ownership}
              onChange={(v) => changeOwnership(v as Ownership)}
              label="Shelf"
            />
          </section>

          {/* Delete */}
          <section className="mt-8 border-t border-lavender pt-5">
            <Button variant="danger" size="sm" onClick={remove}>
              <Trash2 className="h-4 w-4" />
              Delete book
            </Button>
          </section>
        </div>
      </div>

      {/* Summary, subjects, author bios — full width below the main panel.
          Read straight from the cached record (no external call on open). */}
      <section className="mt-10 border-t border-lavender pt-6">
        <div className="mb-4 flex justify-end">
          <Button variant="outline" size="sm" onClick={refetchMetadata} disabled={refetching}>
            {refetching ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <RefreshCw className="h-4 w-4" />
            )}
            Re-fetch metadata
          </Button>
        </div>
        {correction && (
          <div
            role="region"
            aria-label="Catalog correction"
            className="mb-5 rounded-2xl border border-lavender bg-card p-4 text-sm"
          >
            <p className="font-medium text-ink">The catalog lists this ISBN as:</p>
            <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
              {correction.title !== undefined && (
                <>
                  <dt className="text-teal">Title</dt>
                  <dd className="text-ink">
                    {correction.title} <span className="text-teal">(you have “{book.title}”)</span>
                  </dd>
                </>
              )}
              {correction.authors !== undefined && (
                <>
                  <dt className="text-teal">Author</dt>
                  <dd className="text-ink">
                    {correction.authors.join(", ")}{" "}
                    <span className="text-teal">(you have “{book.authors.join(", ") || "none"}”)</span>
                  </dd>
                </>
              )}
            </dl>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button size="sm" onClick={acceptCorrection}>
                Use the catalog&apos;s version
              </Button>
              <Button size="sm" variant="outline" onClick={() => setCorrection(null)}>
                Keep mine
              </Button>
            </div>
          </div>
        )}
        <BookInfo
          data={
            hasCachedInfo
              ? ({
                  description: book.description,
                  subjects: book.subjects ?? [],
                } satisfies BookInfoData)
              : fetchedInfo
          }
          loading={hasCachedInfo ? false : fetchedLoading}
        />
      </section>

      <MoreLikeThis bookId={book._id} books={allBooks ?? []} />
      <FriendPicks
        library={allBooks ?? []}
        target={book}
        title="On your friends' shelves"
        layout="grid"
      />
      <DiscoverPicks
        library={allBooks ?? []}
        target={book}
        title="More to discover"
        layout="grid"
      />
      {confirmDialog}
    </AppShell>
  )
}

// Optional user-uploaded cover. Picks an image, POSTs it to a Convex upload URL,
// then attaches the returned storageId to the book. The live query swaps the
// cover in automatically. "Remove" reverts to the auto-fetched cover.
const MAX_COVER_BYTES = 5 * 1024 * 1024 // 5 MB

function CoverControls({ book }: { book: BookWithCover }) {
  const generateUploadUrl = useMutation(api.books.generateCoverUploadUrl)
  const setBookCover = useMutation(api.books.setBookCover)
  const removeBookCover = useMutation(api.books.removeBookCover)
  const inputRef = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const hasCustom = book.coverStorageId !== undefined

  const onPick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = "" // let the user re-pick the same file later
    if (!file) return
    if (!file.type.startsWith("image/")) {
      toast.error("Please choose an image file.")
      return
    }
    if (file.size > MAX_COVER_BYTES) {
      toast.error("That image is over 5 MB — pick a smaller one.")
      return
    }
    setBusy(true)
    try {
      const uploadUrl = await generateUploadUrl()
      const res = await fetch(uploadUrl, {
        method: "POST",
        headers: { "Content-Type": file.type },
        body: file,
      })
      if (!res.ok) throw new Error("upload failed")
      const { storageId } = (await res.json()) as { storageId: Id<"_storage"> }
      await setBookCover({ id: book._id, storageId })
      toast.success("Cover updated.")
    } catch {
      toast.error("Couldn't upload that cover. Try again.")
    } finally {
      setBusy(false)
    }
  }

  const onRemove = async () => {
    setBusy(true)
    try {
      await removeBookCover({ id: book._id })
      toast.success("Reverted to the default cover.")
    } catch {
      toast.error("Couldn't remove the cover.")
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="mt-3 flex flex-col items-center gap-1.5">
      <input ref={inputRef} type="file" accept="image/*" hidden onChange={onPick} />
      <Button
        variant="outline"
        size="sm"
        className="w-full"
        disabled={busy}
        onClick={() => inputRef.current?.click()}
      >
        <ImagePlus className="h-4 w-4" />
        {busy ? "Uploading…" : hasCustom ? "Replace cover" : "Upload cover"}
      </Button>
      {hasCustom && !busy && (
        <button onClick={onRemove} className="text-xs text-teal hover:underline pointer-coarse:py-3">
          Remove custom cover
        </button>
      )}
    </div>
  )
}

function Segmented({
  options,
  value,
  onChange,
  label,
}: {
  options: { value: string; label: string }[]
  value: string
  onChange: (value: string) => void
  label: string
}) {
  return (
    <div role="group" aria-label={label} className="inline-flex max-w-full flex-wrap rounded-[22px] border border-lavender bg-card p-1">
      {options.map((opt) => (
        <button
          key={opt.value}
          aria-pressed={value === opt.value}
          onClick={() => onChange(opt.value)}
          className={cn(
            "rounded-full px-4 py-1.5 text-sm pointer-coarse:py-3 font-medium transition-colors",
            value === opt.value ? "bg-accent text-on-accent" : "text-ink/85 hover:bg-lavender/50",
          )}
        >
          {opt.label}
        </button>
      ))}
    </div>
  )
}
