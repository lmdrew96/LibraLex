import { createRequire } from "module"

// Read the app version from package.json at build time and expose it to the
// client (NEXT_PUBLIC_*), so the UI can show it without bundling package.json.
const require = createRequire(import.meta.url)
const { version } = require("./package.json")

/** @type {import('next').NextConfig} */
const nextConfig = {
  typescript: {
    ignoreBuildErrors: false,
  },
  env: {
    NEXT_PUBLIC_APP_VERSION: version,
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
}

export default nextConfig
