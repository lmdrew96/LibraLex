"use client"

import { type ReactNode, useEffect } from "react"
import Link from "next/link"
import { usePathname } from "next/navigation"
import { rpc, useApi } from "@/lib/api"
import { BookMarked, Search, Settings, Sparkles, Users } from "lucide-react"
import { cn } from "@/lib/utils"
import { AccountMenu } from "@/components/account-menu"
import { AddBookDialog } from "@/components/add-book-dialog"
import { ThemeQuickToggle } from "@/components/theme-toggle"

// Four tabs so the rail fits a 375px phone without scrolling. Wishlist and
// History are views inside Shelf (/?view=…), not tabs of their own.
const NAV = [
  { href: "/", label: "Shelf", icon: BookMarked },
  { href: "/search", label: "Search", icon: Search },
  { href: "/friends", label: "Friends", icon: Users },
  { href: "/recs", label: "Recs", icon: Sparkles },
] as const

// Whether this page load has already sent the browser's timezone. AppShell
// remounts on every navigation, so module scope (not a ref) makes the sync run
// once per session.
let timeZoneSynced = false

// Keep the profile's IANA zone current, so server-side surfaces (the MCP reading
// stats' "this year") use the user's local calendar, not UTC. Plain rpc (not
// useRpc): this background write shouldn't refetch every open query.
function useTimeZoneSync() {
  useEffect(() => {
    if (timeZoneSynced) return
    timeZoneSynced = true
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone
    rpc("users.syncTimeZone", { timeZone }).catch((err: unknown) => {
      timeZoneSynced = false // let the next navigation retry
      console.error("syncTimeZone failed", err)
    })
  }, [])
}

export function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname()
  useTimeZoneSync()

  const incoming = useApi("friends.getIncomingRequests", {})
  const unreadRecs = useApi("recs.unreadCount", {})

  // Spoken with the badge count, e.g. "Friends, 2 friend requests".
  const badgeNoun = (href: string, n: number): string =>
    href === "/friends" ? `friend request${n === 1 ? "" : "s"}` : `new recommendation${n === 1 ? "" : "s"}`

  const badgeFor = (href: string): number => {
    if (href === "/friends") return incoming?.length ?? 0
    if (href === "/recs") return unreadRecs ?? 0
    return 0
  }

  return (
    <div className="min-h-dvh bg-surface">
      <header className="sticky top-0 z-30 border-b border-lavender bg-surface/85 backdrop-blur">
        <div className="mx-auto flex max-w-5xl items-center justify-between px-4 py-3">
          <Link href="/" className="font-display text-2xl text-brass">
            LibraLex
          </Link>
          <div className="flex items-center gap-1.5 sm:gap-3">
            <AddBookDialog compact />
            <ThemeQuickToggle />
            <Link
              href="/settings"
              aria-label="Settings"
              className={cn(
                "flex h-11 w-11 items-center justify-center rounded-full transition-colors",
                pathname.startsWith("/settings")
                  ? "bg-accent text-on-accent"
                  : "text-ink/85 hover:bg-lavender/60",
              )}
            >
              <Settings className="h-5 w-5" />
            </Link>
            <AccountMenu />
          </div>
        </div>
        {/* overflow-x-auto is only a safety net — four tabs fit a 375px phone. */}
        <nav className="mx-auto flex max-w-5xl gap-1 overflow-x-auto px-3 pb-2">
          {NAV.map(({ href, label, icon: Icon }) => {
            const active = href === "/" ? pathname === "/" : pathname.startsWith(href)
            const badge = badgeFor(href)
            return (
              <Link
                key={href}
                href={href}
                aria-current={active ? "page" : undefined}
                aria-label={badge > 0 ? `${label}, ${badge} ${badgeNoun(href, badge)}` : label}
                className={cn(
                  "relative flex h-11 shrink-0 items-center justify-center gap-2 rounded-full px-3 text-sm font-medium transition-colors sm:px-4",
                  active ? "bg-accent text-on-accent" : "text-ink/85 hover:bg-lavender/60",
                )}
              >
                <Icon className="h-4 w-4 shrink-0" />
                {/* On phones the rail collapses to icons to de-crowd; the active
                    tab keeps its label as the "you are here" anchor, and every tab
                    shows its label again at sm+. aria-label covers screen readers. */}
                <span className={cn(!active && "hidden sm:inline")}>{label}</span>
                {badge > 0 && (
                  <span
                    className={cn(
                      "ml-0.5 inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-xs font-semibold",
                      active ? "bg-on-accent text-accent" : "bg-ink text-surface",
                    )}
                  >
                    {badge}
                  </span>
                )}
              </Link>
            )
          })}
        </nav>
      </header>
      <main className="mx-auto max-w-5xl px-4 py-6">{children}</main>
    </div>
  )
}
