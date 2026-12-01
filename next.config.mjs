import { createRequire } from "module"

// Read the app version from package.json at build time and expose it to the
// client (NEXT_PUBLIC_*), so the UI can show it without bundling package.json.
const require = createRequire(import.meta.url)
const { version } = require("./package.json")

// Production values for the NEXT_PUBLIC_* settings the app can't build without.
// Used only when the environment doesn't supply them, so .env.local still wins
// locally (local Convex backend, same Clerk dev instance).
//
// These are PUBLIC: Next compiles every NEXT_PUBLIC_* into the browser bundle, so
// both are served to every visitor anyway. They live here because Cloudflare
// Workers Builds can't hand build-time values to the build (Worker secrets are
// runtime-only). Without them lib/convex.ts would build its client with an empty
// URL and clerkMiddleware would throw on every request. The real secrets
// (CLERK_SECRET_KEY, GOOGLE_BOOKS_API_KEY) are Worker secrets, never in the repo.
//
// The Clerk key is the ADHDesigns DEV instance (enhanced-shad-4), which is what
// production has always run on. Moving to the production Clerk instance is its
// own migration (user import + Convex userId remap), not a key swap here.
const PUBLIC_PROD_DEFAULTS = {
  NEXT_PUBLIC_CONVEX_URL: "https://beloved-manatee-56.convex.cloud",
  NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_test_ZW5oYW5jZWQtc2hhZC00LmNsZXJrLmFjY291bnRzLmRldiQ",
}
const CONVEX_URL =
  process.env.NEXT_PUBLIC_CONVEX_URL || PUBLIC_PROD_DEFAULTS.NEXT_PUBLIC_CONVEX_URL
const CLERK_PUBLISHABLE_KEY =
  process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY ||
  PUBLIC_PROD_DEFAULTS.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY

/** @type {import('next').NextConfig} */
const nextConfig = {
  typescript: {
    ignoreBuildErrors: false,
  },
  env: {
    NEXT_PUBLIC_APP_VERSION: version,
    NEXT_PUBLIC_CONVEX_URL: CONVEX_URL,
    NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: CLERK_PUBLISHABLE_KEY,
  },
  images: {
    // Google Books cover hosts. <BookCover> uses a plain <img> (covers are
    // external, sized by CSS), but allow these if we ever switch to next/image.
    remotePatterns: [
      { protocol: "https", hostname: "books.google.com" },
      { protocol: "https", hostname: "books.googleusercontent.com" },
    ],
  },
  async headers() {
    // Never let a CDN/browser cache hold a stale service worker — updates to
    // public/sw.js must reach installed clients on their next visit.
    return [
      {
        source: "/sw.js",
        headers: [{ key: "Cache-Control", value: "no-cache, no-store, must-revalidate" }],
      },
    ]
  },
  async rewrites() {
    // Proxy /mcp/* to the Convex HTTP-actions endpoint so the link users hand to
    // Claude rides our own origin (https://libra.adhdesigns.dev/mcp/<token>) instead
    // of the raw deployment host. Next forwards the POST (method + body) through.
    //
    // Derive the …convex.site host from the canonical cloud URL rather than a
    // separately-set SITE_URL env: a cloud deployment's HTTP-actions host is just
    // its .convex.cloud host with .convex.site, and NEXT_PUBLIC_CONVEX_URL is always
    // correct (the client can't connect otherwise). This avoids the prod failure
    // where a stale NEXT_PUBLIC_CONVEX_SITE_URL pointed at localhost and the host
    // refused to proxy to a private address (DNS_HOSTNAME_RESOLVED_PRIVATE). Local
    // dev (127.0.0.1:3210 → :3211, a port swap not a domain swap) keeps the explicit
    // SITE_URL fallback.
    const cloud = CONVEX_URL
    const convexSite =
      cloud && cloud.includes(".convex.cloud")
        ? cloud.replace(".convex.cloud", ".convex.site")
        : process.env.NEXT_PUBLIC_CONVEX_SITE_URL
    if (!convexSite) return []
    return [{ source: "/mcp/:path*", destination: `${convexSite}/mcp/:path*` }]
  },
}

export default nextConfig
