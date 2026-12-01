# LibraLex: Convex → Cloudflare Migration Spec (for Cody)

*Drafted by Coru, Nov 30, 2026, after reading the repo at v0.63.0. Nae approved the direction and two decisions that night (see Decisions). Updated by Cody, Dec 1: Clerk is replaced by hand-rolled auth (Nae's call), Phase 0 results recorded.*

## Why
Nae is moving everything onto the Cloudflare stack she already pays for (Workers Paid). The LibraLex front end has run on Cloudflare since v0.59.0 (OpenNext, `wrangler.jsonc`, `libra.adhdesigns.dev`). Only the **backend** still runs on Convex.

This is a **much smaller job than Folio** (`claude/folio-convex-to-cloudflare-spec.md`):
- **No Durable Objects.** Nothing is co-edited live. One person updates their own shelf, so refetching on focus and after a mutation is enough.
- **No vector database.** Since the v0.63.0 recs rebuild, **nothing reads the book embeddings** (no `vectorSearch` anywhere). They are still written: Gemini on every add, plus an hourly `embed-missing-books` cron. That whole pipeline is dead weight and does not get ported.
- **One worker.** Folio needed a separate `folio-api` worker for its DO class. LibraLex keeps everything in the existing OpenNext worker: D1 + R2 bindings, API routes, and a `scheduled()` handler.

## What Convex does today → where it goes
| Convex today | Cloudflare |
|---|---|
| Tables: `books`, `users`, `friendships`, `recommendations`, `recPicks`, `dismissedBooks` | **D1** (`libralex-db`), same indexes as SQL indexes |
| `ctx.storage`: user-uploaded covers (`coverStorageId` on books + rec snapshots) | **R2** (`libralex-covers`), presigned PUT replacing `generateUploadUrl` |
| `http.ts` `/mcp/<token>` (the claude.ai connector) | A Next route on the **same public URL** (`/mcp/<token>`), so the connector keeps working with no change |
| Queries/mutations/actions (`books`, `shelf`, `shelfAdd`, `friends`, `users`, `recs`, `picks`, `mcpData`, `catalogCorrection`, `enrich`, `googleBooks`, `normalize`, `bookIdentity`) | Server-side modules + API routes (or server actions) reading D1 |
| 14 client components using `useQuery` | Plain fetch + a small cache (SWR or TanStack Query, Cody's pick). Refetch on focus and after your own mutation. **No polling.** |
| `ctx.scheduler.runAfter` → `picks.regenerateIfStale` (rebuild picks shortly after a finish/rating) | Keep `staleSince`. Regenerate lazily on the next Recs/Read Next load when stale, kicked off with `ctx.waitUntil` so the page shows the old picks immediately. No delay timer needed. |
| `crons.monthly` → `retry-missing-book-details` | **Cron Trigger** on the same worker (custom worker entry wrapping OpenNext that exports `scheduled()`) |
| `crons.hourly` → `embed-missing-books` | **Deleted** (embeddings are dead) |
| `@convex-dev/rate-limiter` (friendCodeLookup, picksRefresh, askForBook) | A small D1 token-bucket table. Keep the same rates and the rule that a failed guess still spends its token. (Workers' Rate Limiting binding only does 10s/60s windows, so it can't express "per hour".) |
| Clerk JWT via `auth.config.ts` | **Hand-rolled auth** (see below): `lib/auth.ts` ported from Kindling, accounts + sessions in D1, HttpOnly session cookie. `@clerk/nextjs` is removed. |
| `ANTHROPIC_API_KEY`, `GOOGLE_BOOKS_API_KEY` on the Convex deployment | Worker secrets |

## Do NOT port
- `bookEmbeddings` table, `embed.ts`, `gemini.ts`, `tasteVector.ts`, `users.tasteVector` / `tasteVectorCount`, `books.tasteCountedAt`, the `GEMINI_API_KEY` secret
- `catalogBooks` and `discoveryCache` (deprecated in v0.63.0)
- `users.favoriteGenres` (deprecated in v0.63.0)
- Loan fields (`checkoutDate`, `dueDate`, `returned`, `libraryName`) and the `"library"` ownership value. Make sure `migrations:libraryToNone` has run on prod before the export, or have the import map `"library"` → `"none"`.
- `backfill.ts` and `migrations.ts` bookkeeping
- Legacy `coverId` (Open Library) where `coverUrlFallback` is set. Keep it only on rows with nothing else; book-cover.tsx already handles both.

## Auth: hand-rolled, replacing Clerk (Nae, Dec 1)
Nae is the only real user (plus her test account and Trae's unused June tester account), so Clerk is dropped entirely instead of switching dev → prod. This replaces the earlier "fold in the Clerk prod switch" plan and retires that patch.
- **Port `lib/auth.ts` from Kindling** (the personal-context-mcp / Tangle / Kindling pattern): email + password, PBKDF2 via Web Crypto at 100k iterations (Workers' native cap; the @noble fallback verifies higher counts), opaque 32-byte session ids, HttpOnly + Secure + SameSite=Lax cookie, constant-time compare, per-IP rate limits on sign-in and sign-up. Keep that code verbatim; don't rewrite it.
- **Storage: D1, not Upstash** (Nae, Dec 1). `accounts` and `sessions` tables in `libralex-db`; only the get/put/delete calls change from Kindling's Redis versions. Sessions carry `expiresAt`; expired rows are ignored on read and swept by the cron.
- **Sign-up: open, rate-limited per IP** (Nae, Dec 1), like Kindling. A new account gets a `users` profile + friend code exactly as `ensureProfile` does today.
- **User ids:** a new opaque id per account (`crypto.randomUUID()`), used in every `userId` column. No issuer prefix anywhere.
- **Keeping existing data:** the import script reads a local, never-committed mapping file (`old Convex userId (tokenIdentifier) → email`). It creates one account per mapped user with **no password**, rewrites every user-keyed column to the new id, and prints a one-time **set-password link** per account (a single-use token in a `passwordSetups` table, 24h expiry). Unmapped users are dropped (the import lists them).
- No password-reset email (no mail service yet). A lost password is fixed by re-running the setup-link script for that account.
- Remove `@clerk/nextjs`, `middleware.ts`'s Clerk matcher (replace with a session-cookie check), the Clerk publishable key in `next.config.mjs` PUBLIC_PROD_DEFAULTS, and the `CLERK_SECRET_KEY` Worker secret (after cutover).

## Phase 0: before any code
- [x] **Backup** (Dec 1): `npx convex export --prod --include-file-storage` → `~/Backups/libralex/convex-prod-2026-12-01-with-files.zip` (outside the repo). The flag matters: without it the 5 uploaded covers are missing.
- [x] **Baseline** (Dec 1): books 163 (owned 85, wishlist 33, none 31, library 14; an earlier `wc -l` count said 162 because the file has no final newline), users 3 (2 own books), friendships 1, recommendations 1, recPicks 1, dismissedBooks 67, stored cover files 5. Not ported: bookEmbeddings 162, catalogBooks 2163, discoveryCache 16.
- [x] `libraryToNone` had **not** run on prod (14 library rows). The import applies the same rule: read/reading → `none`, unread → `wishlist`, loan fields dropped.
- [x] Auth question settled: hand-rolled, D1, open sign-up (see Auth).
- [x] Cloudflare resources (Dec 1): D1 `libralex-db` (id `310e53f0-e9e0-4f0e-bb24-f27df7aa6a01`, ENAM) and R2 `libralex-covers` (ENAM), both empty and unbound.
- Work happens on the `convex-to-d1` branch until cutover: Workers Builds deploys every push to `main`.

## Phase 1: data layer
- D1 schema + migrations for the six tables. Arrays (`authors`, `categories`, `subjects`, `hiddenShelves`, `recPicks.picks`) as JSON text columns. Timestamps stay ms-epoch integers.
- R2 bucket + presigned upload route; cover URLs served from R2 (public bucket on a custom subdomain, or a signed-URL route — Cody's pick).
- D1 rate-limit table + helper.
- Done when: a script can write and read every table locally (`wrangler dev` / Local Explorer).

## Phase 2: server modules + routes
- Port the business logic module by module. Keep the pure helpers (`normalize`, `bookIdentity`, `googleBooks`, `openLibrary`, `catalogCorrection`, `enrich`) as plain TS. They barely touch Convex.
- `books.updateBook` and the MCP status writer (`mcpData.setReadingStatusForUser`) share **one** helper with the same length limits. Already done in v0.60.2 (`shelfAdd.assertValidBookEdit`); keep it shared when porting.
- `/mcp/<token>` route with every current tool, same token semantics (lookup by `users.mcpToken`), same timezone handling for "read this year".
- Picks: `staleSince` + lazy regeneration via `waitUntil`; `generatingSince` still guards against overlapping runs.
- Monthly cron: `retryMissingDetails` paging through D1.

## Phase 3: client
- Replace the `useQuery` call sites and the mutation/action hooks. Remove `ConvexProviderWithClerk` and `ClerkProvider`; new `/login` + `/signup` pages and a small account menu replace Clerk's components.
- Optimistic UI where it already exists (status, rating, shelf moves) stays snappy.

## Phase 4: data migration + cutover
1. `scripts/convex-to-d1.mjs`: read the Convex export, drop the do-not-port tables and fields, remap user ids (old Convex tokenIdentifier → new account id via the local mapping file; create the accounts and print set-password links), write D1 rows, copy each `_storage` file to R2 and rewrite `coverStorageId` → the R2 key (on books **and** recommendation snapshots).
2. Dry run against a **preview** D1 + R2. Verify per-table row counts against the Phase 0 baseline, and check that every uploaded cover resolves.
3. Cutover: maintenance flag blocks writes → final Convex export (with `--include-file-storage`) → run the script (creates accounts, prints set-password links) → merge `convex-to-d1` → deploy → Nae sets her password → smoke test.
4. **Keep the Convex deployment untouched (read-only) as the rollback for 1 week**, same as Folio. Then Nae okays deleting it and confirms the delete herself.

## Progress (branch `convex-to-d1`)
- Phase 1 (v0.63.2), Phase 2 (v0.63.3), Phase 3 (v0.63.4) and the import script (v0.63.5) are done and tested locally (wrangler dev + local D1/R2): auth, every RPC area, friends, the friend-rec inbox, Claude picks (live call), covers, MCP, and the cron guard.
- Dry-run import of the Dec 1 backup into local D1 matched every table (books 163, users 3, friendships 1, recommendations 1, recPicks 1, dismissedBooks 67, covers 5). All 14 "library" books were unread → Wishlist. The imported account kept its books, ratings, covers, friend, cached picks and MCP token.

## Cutover runbook (each remote step needs Nae's yes in that session)
1. Stop using the app (it's the only writer). `npx convex export --prod --include-file-storage --path ~/Backups/libralex/convex-prod-final.zip`.
2. `node scripts/convex-to-d1.mjs plan --export <that zip> --out ~/Backups/libralex/import-final`, then Nae fills the emails in `mapping.json` (blank = not imported).
3. `node scripts/convex-to-d1.mjs build --out ~/Backups/libralex/import-final` and check the row counts against the plan.
4. Worker secrets: `wrangler secret put ANTHROPIC_API_KEY`, `wrangler secret put CRON_SECRET` (a long random value); `GOOGLE_BOOKS_API_KEY` stays.
5. `npx wrangler d1 migrations apply libralex-db --remote`, then `node scripts/convex-to-d1.mjs apply --out ~/Backups/libralex/import-final --target remote`.
6. Merge `convex-to-d1` into `main`; Nae pushes (Workers Builds deploys).
7. Nae opens her link from `links.txt`, sets a password, and runs the Done-when checks. Then delete `CLERK_SECRET_KEY` from the Worker and the `import-final` folder (it holds tokens).
8. Leave Convex prod untouched for a week (rollback = revert the merge and push), then Nae okays deleting it.

## Done when
- Sign-in works on `libra.adhdesigns.dev` with the new hand-rolled auth. Nae's and Trae's shelves, the friendship, recs and the MCP token are all intact. No Clerk code or secrets remain.
- Add by search, barcode and ISBN works; uploaded covers show; re-fetch metadata works.
- Recs page: Picked for you, Ask for a book, Read Next, and "Sent to you by friends" all work; finishing or rating a book makes picks regenerate on the next visit.
- The claude.ai LibraLex connector lists its tools and `currently_reading`, `update_reading_status` and `recommend_books` work.
- The monthly cron ran once (trigger it manually and check the logs).
- No `convex` imports left; `convex` and `@convex-dev/rate-limiter` removed from package.json; `convex/` deleted.
- A week of usage checked against Workers Paid's included limits and recorded here.

## Decisions (Nae, Nov 30)
1. ~~Clerk dev → prod is folded into this migration.~~ Superseded Dec 1: Clerk is dropped for hand-rolled auth in D1 with open, rate-limited sign-up (see Auth). The separate Clerk patch is retired.
2. Spec lives here; ChaosPatch gets one patch pointing to it.
3. Domain: stays `libra.adhdesigns.dev` (adhdesigns.dev was renewed mid-Nov 2026).

## Watch-outs
- **Don't rebuild a polling loop.** Refetch on focus and after mutations only.
- D1 is SQLite: one writer, so keep the import in batches and the cron's paging small.
- When a book is deleted, delete its R2 cover too (today: `ctx.storage.delete`).
- A recommendation snapshot can point at the sender's uploaded cover. If the sender later deletes the book, fall back to `coverUrlFallback` (current behavior).
