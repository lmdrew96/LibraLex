"use client"

import Link from "next/link"
import { useQuery } from "convex/react"
import { api } from "@/convex/_generated/api"
import type { Id } from "@/convex/_generated/dataModel"
import { FriendAvatar } from "@/components/friend-avatar"

type FriendCopy = {
  displayName: string
  rating?: number
  readStatus: "unread" | "reading" | "read"
}

const relation = (f: FriendCopy): string =>
  f.rating !== undefined
    ? `rated it ${f.rating}★`
    : f.readStatus === "read"
      ? "read it"
      : f.readStatus === "reading"
        ? "is reading it"
        : "has this"

/** "Trae has this" on a book page: friends with the same book (shelf.friendsWithBook).
 *  The only place friends' books show up outside their own shelves. */
export function FriendsWithBook({ bookId }: { bookId: Id<"books"> }) {
  const friends = useQuery(api.shelf.friendsWithBook, { bookId })
  if (!friends || friends.length === 0) return null
  return (
    <ul className="mt-4 flex flex-col gap-1.5" aria-label="Friends with this book">
      {friends.map((f) => (
        <li key={f.profileId}>
          <Link
            href={`/friends/${f.profileId}`}
            className="inline-flex items-center gap-2 text-sm text-teal hover:text-ink hover:underline"
          >
            <FriendAvatar name={f.displayName} avatarUrl={f.avatarUrl} size="sm" />
            <span>
              <span className="font-medium text-ink">{f.displayName}</span> {relation(f)}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  )
}
