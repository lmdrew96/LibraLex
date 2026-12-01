import { NextResponse, type NextRequest } from "next/server"

// Page gate for hand-rolled auth (replaces clerkMiddleware). A visitor without a
// session cookie is sent to /login, keeping where they were headed (e.g. an
// /add/<code> share link) in ?redirect_url. This only checks that the cookie is
// present — the real check (session row in D1, not expired) happens in every API
// route via lib/server/auth.requestUserId, which answers 401 for a stale cookie.
//
// Public: the auth pages, the API (each route authenticates itself), the MCP door
// (per-token auth; Claude has no cookie), shared wishlists (/w/<token>), and the extensionless icon/OG routes,
// which a logged-out browser and social crawlers must be able to fetch.

const SESSION_COOKIE = "libralex_session" // lib/server/auth.ts SESSION_COOKIE

const PUBLIC_PREFIXES = [
  "/login",
  "/signup",
  "/set-password",
  "/api/",
  "/mcp/",
  "/w/", // public wishlist share links (token-gated, no account needed)
  "/icon", // /icon, /icon-192, /icon-512
  "/apple-icon",
  "/opengraph-image",
]

export function middleware(req: NextRequest): NextResponse | undefined {
  const { pathname, search } = req.nextUrl
  if (PUBLIC_PREFIXES.some((p) => pathname.startsWith(p))) return undefined
  if (req.cookies.get(SESSION_COOKIE)?.value) return undefined

  const loginUrl = new URL("/login", req.url)
  const dest = pathname + search
  if (dest && dest !== "/") loginUrl.searchParams.set("redirect_url", dest)
  return NextResponse.redirect(loginUrl)
}

export const config = {
  matcher: [
    "/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)",
  ],
}
