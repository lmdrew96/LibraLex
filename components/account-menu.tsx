"use client"

import { useEffect, useRef, useState } from "react"
import Link from "next/link"
import { LogOut, Settings } from "lucide-react"
import { toast } from "sonner"
import { useApi } from "@/lib/api"
import { signOut } from "@/lib/auth-client"
import { FriendAvatar } from "@/components/friend-avatar"

/** The header's account button (replaces Clerk's UserButton): your avatar, and a
 *  small menu with your name, Settings and Sign out. Closes on outside click / Esc. */
export function AccountMenu() {
  const profile = useApi("users.getMyProfile", {})
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const name = profile?.displayName ?? "Reader"

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent): void => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") setOpen(false)
    }
    document.addEventListener("mousedown", onDown)
    document.addEventListener("keydown", onKey)
    return () => {
      document.removeEventListener("mousedown", onDown)
      document.removeEventListener("keydown", onKey)
    }
  }, [open])

  const onSignOut = async (): Promise<void> => {
    try {
      await signOut()
    } catch {
      toast.error("Couldn't sign out. Try again.")
    }
  }

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Account: ${name}`}
        className="flex h-11 w-11 items-center justify-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal"
      >
        <FriendAvatar name={name} avatarUrl={profile?.avatarUrl} size="sm" />
      </button>
      {open && (
        <div
          role="menu"
          className="absolute right-0 top-12 z-40 w-56 rounded-2xl border border-lavender bg-card p-2 shadow-[var(--shadow-swatch)]"
        >
          <p className="truncate px-3 pb-2 pt-1 text-sm font-medium text-ink">{name}</p>
          <Link
            role="menuitem"
            href="/settings"
            onClick={() => setOpen(false)}
            className="flex items-center gap-2 rounded-xl px-3 py-2 text-sm text-ink hover:bg-lavender/50 pointer-coarse:py-3"
          >
            <Settings className="h-4 w-4 text-teal" />
            Settings
          </Link>
          <button
            role="menuitem"
            type="button"
            onClick={onSignOut}
            className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-sm text-ink hover:bg-lavender/50 pointer-coarse:py-3"
          >
            <LogOut className="h-4 w-4 text-teal" />
            Sign out
          </button>
        </div>
      )}
    </div>
  )
}
