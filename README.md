# LibraLex

Your shelf, digitized — a personal book catalog that tracks what you **own**, what you **want**, and everything you've **read** (including library books and borrowed copies, on the "Don't own" shelf).

Production target: **libra.adhdesigns.dev** · ChaosPatch slug: `chaosshelf`

## Stack

- **Next.js 16** (App Router, Turbopack) · React 19 · TypeScript strict
- **Cloudflare Workers** (one OpenNext worker): **D1** `libralex-db` for data, **R2** `libralex-covers` for uploaded covers, a monthly Cron Trigger
- **Auth:** hand-rolled email + password (PBKDF2 via Web Crypto, opaque session ids in D1, HttpOnly cookie), ported from Kindling
- **Claude** (Haiku 5.5, via `@anthropic-ai/sdk`) — book recommendations; model set once in `lib/server/claude.ts`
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
  api/search/route.ts     Server-side Open Library + Google Books search (+ author lookup)
  api/book-info/route.ts  On-demand enrichment for the detail view (cache-miss fallback)
  api/enrich/route.ts     Re-run the enrich pipeline for one book ("Re-fetch metadata")
  icon · apple-icon · opengraph-image · manifest   Generated brand assets (next/og)
  error · not-found · global-error                  Branded error boundaries
  api/rpc/[name]/route.ts the data API: POST /api/rpc/<module.fn> (registry in lib/server/api.ts)
  api/auth/route.ts       sign-up / sign-in / sign-out / set-password
  api/books/[id]/cover    upload (POST) / remove (DELETE) a book's own cover → R2
  api/covers/[...key]     serve an uploaded cover from R2
  api/cron/route.ts       the monthly job (called by worker.ts scheduled(), CRON_SECRET-guarded)
  mcp/[token]/route.ts    the claude.ai connector (MCP door)
  login · signup · set-password                     auth pages
migrations/0001_init.sql  the D1 schema
worker.ts                 Worker entry: OpenNext's fetch + scheduled() for the Cron Trigger
middleware.ts             page gate: no session cookie → /login?redirect_url=…
lib/server/               server-only modules (D1/R2 via getCloudflareContext)
  db.ts · errors.ts · rate-limit.ts   bindings, user-facing errors, D1 token buckets
  auth.ts               accounts, sessions, set-password links
  books.ts              shelf reads/writes, the one add path (dedupe), covers, enrichment, monthly retry
  social.ts             profiles, MCP token, friends, friends' shelves, friend-sent recs
  picks.ts · claude.ts  the one rec path: Claude reads the shelf → verified picks (cached), Ask for a book, read next
  mcp.ts · mcp-data.ts  the MCP server — hand-rolled JSON-RPC 2.0, per-user token auth (13 tools)
  api.ts                the RPC registry (names + zod args)
lib/core/                 pure catalog logic shared by server + routes: googleBooks, openLibrary, enrich, normalize, bookIdentity, catalogCorrection
components/
  book-cover.tsx        renders covers by Open Library coverId (rate-limit-free) → fallback → placeholder
  add-book-dialog.tsx   search → ownership picker → save (with manual-entry escape hatch + barcode scan)
  app-shell.tsx         header + nav (friends / recs badges), account menu, timezone sync
  picked-for-you · pick-card · ask-for-a-book · read-next · friends-with-book · markdown
  book-card · book-grid · empty-state · ui/* (button, dialog, skeleton, confirm-dialog)
lib/
  api.ts                client: useApi / useRpc (SWR; refetch on focus + after every write) and cover upload
  auth-client.ts        client: sign in / up / out, set password
  dates.ts              <input type="date"> bridges on LOCAL day boundaries (no UTC off-by-one)
  enrich-on-add.ts · book-key.ts · types.ts · utils.ts · use-*.ts hooks
```

Every /api route resolves the session cookie to an account before touching data; the MCP door resolves its own per-user token instead. No polling: queries refetch on window focus and after your own writes.

## Local development

```bash
pnpm install
npx wrangler d1 migrations apply libralex-db --local   # once, and after adding a migration
pnpm cf:preview                                        # build + run the Worker locally (local D1/R2)
```

Runtime secrets for local runs go in `.dev.vars` (gitignored): `ANTHROPIC_API_KEY`, `GOOGLE_BOOKS_API_KEY` (optional), `CRON_SECRET`. Without a `.dev.vars`, wrangler falls back to `.env.local`.

### Cover search

Open Library `cover_i` ids render covers with no rate limit (primary path). Google Books backfills covers OL lacks — keyless requests share a daily quota (HTTP 429 when exhausted), at which point those books just show a styled placeholder. Set `GOOGLE_BOOKS_API_KEY` to raise the limit; no code change needed.

## Deploy

Cloudflare Workers via OpenNext (`@opennextjs/cloudflare`), deployed by Workers Builds on push to `main`. Never `wrangler deploy` from a laptop: it overwrites the Worker's dashboard config.

1. **Database:** `npx wrangler d1 migrations apply libralex-db --remote` before deploying a new migration.
2. **Build:** `pnpm build` runs the OpenNext build (`pnpm next:build` is plain `next build`). `wrangler.jsonc` `main` is `worker.ts`, which wraps the OpenNext worker and adds `scheduled()`.
3. **Worker secrets** (runtime): `ANTHROPIC_API_KEY`, `GOOGLE_BOOKS_API_KEY`, `CRON_SECRET`.
4. **Domain:** `libra.adhdesigns.dev`, declared as a `custom_domain` route in `wrangler.jsonc`. Every route must live there.
5. **Local Worker check:** `pnpm cf:preview` (needs a `.dev.vars` with the runtime secrets).
