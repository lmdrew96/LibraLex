# LibraLex

Your shelf, digitized — a personal book catalog that tracks what you **own**, what you **want**, and everything you've **read** (including library books and borrowed copies, on the "Don't own" shelf).

Production target: **libra.adhdesigns.dev** · ChaosPatch slug: `chaosshelf`

## Stack

- **Next.js 16** (App Router, Turbopack) · React 19 · TypeScript strict
- **Convex** — realtime DB + serverless functions (`books` + `users`/`friendships`/`recommendations`/`recPicks`/`dismissedBooks`)
- **Claude** (Haiku 5.5, via `@anthropic-ai/sdk` in Convex) — book recommendations; model set once in `convex/claude.ts`
- **Clerk** — auth (shared ADHDesigns instance)
- **Tailwind v4** + ADHDesigns brand theme
- Open Library (primary) + Google Books (cover fallback) for search/autofill

## Architecture

```
app/
  page.tsx                Shelf (home) — owned books, status filter, sort, "Read next" card
  search/page.tsx         Search the catalog by title, author or ISBN
  history/page.tsx        Reading / Read tabs across every shelf (your nightstand + log)
  wishlist/page.tsx       Wishlist — one-tap "I got this" → owned
  recs/page.tsx           Recommendations — Picked for you (Claude) · Ask for a book · friend-sent inbox
  friends/page.tsx        Friends — codes, requests; friends/[friendId] views a friend's shelf
  author/[name]/page.tsx  An author's catalog (popular-first)
  book/[id]/page.tsx      Detail + edit (autosave: status, rating, finish date, review, ownership, cover, delete)
  add/[code]/page.tsx     Friend-code deep link (add-by-shared-link)
  settings/page.tsx       Theme · friend visibility · MCP connection link · reading-history maintenance
  login, signup           Clerk auth pages
  api/search/route.ts     Server-side Open Library + Google Books search (+ author lookup)
  api/book-info/route.ts  On-demand enrichment for the detail view (cache-miss fallback)
  api/enrich/route.ts     Re-run the enrich pipeline for one book ("Re-fetch metadata")
  icon · apple-icon · opengraph-image · manifest   Generated brand assets (next/og)
  error · not-found · global-error                  Branded error boundaries
convex/
  schema.ts             books + users + friendships + recommendations + recPicks + dismissedBooks (+ indexes)
  books.ts              queries (list/get) + mutations (CRUD, cover upload, community rating)
  friends.ts            friend requests, accept/decline, remove; the areFriends gate
  shelf.ts              getFriendShelf — a friend's shelf, minus any shelves they keep private
  recs.ts               friend-sent recommendation inbox (send / add-to-shelf / dismiss)
  picks.ts              the one rec path: Claude reads the shelf → verified picks (cached), Ask for a book, read next, MCP recommend_books, "not interested"
  claude.ts             CLAUDE_MODEL + client (needs ANTHROPIC_API_KEY on the Convex deployment)
  mcpData.ts            internal data layer for the MCP door (compact, chat-friendly shapes)
  http.ts               the MCP server — hand-rolled JSON-RPC 2.0, per-user token auth (14 tools)
  mcpAuth.ts            mint / resolve / revoke the per-user MCP token
  enrich.ts · normalize.ts · backfill.ts   enrich-once pipeline + monotonic data cleanup
  users.ts              profile sync (display name, friend code, timezone, shelf visibility)
  util.ts               shared auth helpers + text length caps
  auth.config.ts        Clerk JWT validation (CLERK_JWT_ISSUER_DOMAIN)
components/
  book-cover.tsx        renders covers by Open Library coverId (rate-limit-free) → fallback → placeholder
  add-book-dialog.tsx   search → ownership picker → save (with manual-entry escape hatch + barcode scan)
  app-shell.tsx         header + nav (friends / recs badges), profile sync
  picked-for-you · pick-card · ask-for-a-book · read-next · friends-with-book · markdown
  book-card · book-grid · empty-state · ui/* (button, dialog, skeleton, confirm-dialog)
lib/
  dates.ts              <input type="date"> bridges on LOCAL day boundaries (no UTC off-by-one)
  enrich-on-add.ts · book-key.ts · types.ts · utils.ts · use-*.ts hooks
```

All Convex functions are auth-scoped (`identity.tokenIdentifier`); the MCP door resolves its own per-user token before any read. Queries return empty/null before auth resolves; mutations throw.

## Local development

```bash
pnpm install
npx convex dev          # runs the backend, regenerates convex/_generated, watches for changes
pnpm dev                # in a second terminal — http://localhost:3000
```

`.env.local` (gitignored) needs Clerk keys + the Convex vars (`npx convex dev` writes the Convex ones for you). See `.env.example`. Local dev currently uses a **local Convex deployment** and the shared ADHDesigns Clerk dev instance (`enhanced-shad-4`).

The Convex deployment also needs the Clerk issuer set:

```bash
npx convex env set CLERK_JWT_ISSUER_DOMAIN https://enhanced-shad-4.clerk.accounts.dev
npx convex env set ANTHROPIC_API_KEY <key>   # recommendations; Convex does not read .env.local
```

### Cover search

Open Library `cover_i` ids render covers with no rate limit (primary path). Google Books backfills covers OL lacks — keyless requests share a daily quota (HTTP 429 when exhausted), at which point those books just show a styled placeholder. Set `GOOGLE_BOOKS_API_KEY` to raise the limit; no code change needed.

## Deploy

Cloudflare Workers via OpenNext (`@opennextjs/cloudflare`), deployed by Workers Builds on push to `main`. Never `wrangler deploy` from a laptop: it overwrites the Worker's dashboard config.

1. **Convex prod** (`beloved-manatee-56`): `npx convex deploy`; `CLERK_JWT_ISSUER_DOMAIN` is set on the prod deployment.
2. **Build:** `pnpm build` runs the OpenNext build (`pnpm next:build` is plain `next build`). The public prod values (Convex URL, Clerk publishable key) are defaults in `next.config.mjs`, because Workers Builds can't pass build-time env.
3. **Worker secrets** (runtime): `CLERK_SECRET_KEY`, `GOOGLE_BOOKS_API_KEY`.
4. **Domain:** `libra.adhdesigns.dev`, declared as a `custom_domain` route in `wrangler.jsonc`. Every route must live there.
5. **Local Worker check:** `pnpm cf:preview` (needs a `.dev.vars` with the runtime secrets).
