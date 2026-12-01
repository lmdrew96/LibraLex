"use client"

import { type ReactNode, useEffect } from "react"
import Link from "next/link"
import { usePathname } from "next/navigation"
import { useConvexAuth, useMutation, useQuery } from "convex/react"
import { UserButton, useUser } from "@clerk/nextjs"
import { BookMarked, Search, Settings, Sparkles, Users } from "lucide-react"
import { api } from "@/convex/_generated/api"
import { cn } from "@/lib/utils"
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

// What this page load last sent to ensureProfile. AppShell remounts on every
// navigation, so module scope (not a ref) is what makes the sync run once per
// session — and again only if the name, avatar or zone actually changes.
let lastProfileSync: string | null = null

// Keeps the caller's profile (and friend code) minted + in sync with Clerk once
// per authenticated session. Invisible — this is the universal authed wrapper, so
// it's the natural place to guarantee a profile exists before any social view.
function useProfileSync() {
  const { user, isLoaded } = useUser()
  const ensureProfile = useMutation(api.users.ensureProfile)
  const { isAuthenticated } = useConvexAuth()

  const userId = user?.id
  const displayName =
    user?.fullName || user?.firstName || user?.username || "Reader"
  const avatarUrl = user?.imageUrl

  useEffect(() => {
    if (!isLoaded || !userId || !isAuthenticated) return
    // Capture the browser's IANA zone so server-side surfaces (the MCP reading
    // stats' "this year") use the user's local calendar, not UTC.
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone
    const signature = JSON.stringify([userId, displayName, avatarUrl, timeZone])
    if (lastProfileSync === signature) return
    lastProfileSync = signature
    ensureProfile({ displayName, avatarUrl, timeZone }).catch((err: unknown) => {
      lastProfileSync = null // let the next navigation retry
      console.error("ensureProfile failed", err)
    })
  }, [isLoaded, userId, isAuthenticated, displayName, avatarUrl, ensureProfile])
}

export function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname()
  useProfileSync()

  const incoming = useQuery(api.friends.getIncomingRequests)
  const unreadRecs = useQuery(api.recs.unreadCount)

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
          <Link href="/" className="font-display text-2xl font-semibold text-ink">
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
                  ? "bg-teal text-surface"
                  : "text-ink/85 hover:bg-lavender/60",
              )}
            >
              <Settings className="h-5 w-5" />
            </Link>
            <UserButton />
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
                  active ? "bg-teal text-surface" : "text-ink/85 hover:bg-lavender/60",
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
                      active ? "bg-surface text-teal" : "bg-ink text-surface",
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
