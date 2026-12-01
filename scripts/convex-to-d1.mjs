#!/usr/bin/env node
// Convex export → D1 + R2 (CONVEX-TO-CLOUDFLARE-SPEC.md, Phase 4). Three steps:
//
//   node scripts/convex-to-d1.mjs plan  --export <zip> --out <dir>
//     Unzips the export and writes <dir>/mapping.json: one entry per old user
//     (name, friend code, book count) with an empty "email". Fill those in;
//     a user left blank is not imported (the build lists who was dropped).
//
//   node scripts/convex-to-d1.mjs build --out <dir> [--base-url https://libra.adhdesigns.dev]
//     Reads <dir>/export + mapping.json and writes <dir>/import.sql, the uploaded
//     covers renamed to their R2 keys in <dir>/covers/, and <dir>/links.txt (one
//     set-password link per account, valid 7 days). Touches nothing remote.
//
//   node scripts/convex-to-d1.mjs apply --out <dir> --target local|remote
//     Runs import.sql on D1 and puts each cover in R2 via wrangler.
//
// Keep <dir> OUTSIDE the repo: import.sql holds MCP tokens and setup tokens.
// Drops what the spec says not to port (embeddings, catalogBooks,
// discoveryCache, favoriteGenres, taste vectors, loan fields) and applies the
// libraryToNone rule (read/reading → none, unread → wishlist). Book and profile
// ids are kept, so /book/<id> and /friends/<id> URLs keep working.

import { execFileSync } from "node:child_process"
import { randomBytes, randomUUID } from "node:crypto"
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"

const [mode, ...rest] = process.argv.slice(2)
const flag = (name, fallback) => {
  const i = rest.indexOf(`--${name}`)
  return i >= 0 ? rest[i + 1] : fallback
}
const die = (msg) => {
  console.error(`✖ ${msg}`)
  process.exit(1)
}
const out = resolve(flag("out") ?? die("--out <dir> is required"))
const exportDir = join(out, "export")

const readTable = (table) => {
  const p = join(exportDir, table, "documents.jsonl")
  if (!existsSync(p)) return []
  return readFileSync(p, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l))
}

// ── plan ─────────────────────────────────────────────────────────────────────
if (mode === "plan") {
  const zip = resolve(flag("export") ?? die("--export <zip> is required"))
  if (resolve(out).startsWith(process.cwd())) die("--out must be outside the repo (it will hold tokens).")
  mkdirSync(exportDir, { recursive: true })
  execFileSync("unzip", ["-oq", zip, "-d", exportDir])
  const books = readTable("books")
  const mapping = {}
  for (const u of readTable("users")) {
    mapping[u.userId] = {
      displayName: u.displayName,
      friendCode: u.friendCode,
      books: books.filter((b) => b.userId === u.userId).length,
      email: "",
    }
  }
  writeFileSync(join(out, "mapping.json"), JSON.stringify(mapping, null, 2) + "\n")
  console.log(`Unzipped to ${exportDir}`)
  console.table(Object.values(mapping).map(({ displayName, friendCode, books: n }) => ({ displayName, friendCode, books: n })))
  console.log(`Fill in each "email" in ${join(out, "mapping.json")}, then run build.`)
  process.exit(0)
}

// ── build ────────────────────────────────────────────────────────────────────
if (mode === "build") {
  const base = (flag("base-url", "https://libra.adhdesigns.dev") ?? "").replace(/\/$/, "")
  const mapping = JSON.parse(readFileSync(join(out, "mapping.json"), "utf8"))
  const now = Date.now()

  const sql = (v) =>
    v === undefined || v === null
      ? "NULL"
      : typeof v === "number"
        ? String(v)
        : typeof v === "boolean"
          ? (v ? "1" : "0")
          : `'${String(v).replace(/'/g, "''")}'`
  const json = (v) => (v === undefined || v === null ? "NULL" : sql(JSON.stringify(v)))
  const lines = []
  const insert = (table, row) => {
    const cols = Object.keys(row)
    lines.push(`INSERT INTO ${table} (${cols.join(", ")}) VALUES (${cols.map((c) => row[c]).join(", ")});`)
  }

  // Accounts: one per mapped user, no password until the setup link is used.
  const accountOf = new Map() // old Convex userId → new account id
  const links = []
  const dropped = []
  const seenEmails = new Set()
  for (const [oldId, m] of Object.entries(mapping)) {
    const email = String(m.email ?? "").trim().toLowerCase()
    if (!email) {
      dropped.push(m.displayName)
      continue
    }
    if (seenEmails.has(email)) die(`Duplicate email in mapping.json: ${email}`)
    seenEmails.add(email)
    const id = randomUUID()
    accountOf.set(oldId, id)
    insert("accounts", { id: sql(id), email: sql(email), createdAt: sql(now) })
    const token = randomBytes(32).toString("base64url")
    insert("passwordSetups", { token: sql(token), accountId: sql(id), expiresAt: sql(now + 7 * 24 * 60 * 60 * 1000) })
    links.push(`${m.displayName} <${email}>: ${base}/set-password?token=${token}`)
  }
  const acct = (oldId) => accountOf.get(oldId)

  for (const u of readTable("users")) {
    if (!acct(u.userId)) continue
    const hidden = (u.hiddenShelves ?? []).map((s) => (s === "library" ? "none" : s))
    insert("users", {
      id: sql(u._id),
      userId: sql(acct(u.userId)),
      displayName: sql(u.displayName),
      avatarUrl: sql(u.avatarUrl),
      friendCode: sql(u.friendCode),
      timeZone: sql(u.timeZone),
      mcpToken: sql(u.mcpToken),
      hiddenShelves: hidden.length ? json([...new Set(hidden)]) : "NULL",
      onboardingDismissedAt: sql(u.onboardingDismissedAt),
      createdAt: sql(Math.round(u.createdAt ?? u._creationTime)),
    })
  }

  // Uploaded covers: _storage/<id>.<ext> → R2 key covers/<bookId>/<storageId>.
  const storage = new Map(readTable("_storage").map((f) => [f._id, f]))
  const storageFiles = existsSync(join(exportDir, "_storage")) ? readdirSync(join(exportDir, "_storage")) : []
  const coverKeyOf = new Map() // storageId → R2 key
  const covers = [] // { key, file, contentType }
  mkdirSync(join(out, "covers"), { recursive: true })

  let library = 0
  const books = readTable("books")
  for (const b of books) {
    if (!acct(b.userId)) continue
    let ownership = b.ownership
    if (ownership === "library") {
      library++
      ownership = b.readStatus === "unread" ? "wishlist" : "none"
    }
    let coverKey = null
    if (b.coverStorageId) {
      const meta = storage.get(b.coverStorageId)
      const file = storageFiles.find((f) => f.startsWith(`${b.coverStorageId}.`))
      if (meta && file) {
        coverKey = `covers/${b._id}/${b.coverStorageId}`
        coverKeyOf.set(b.coverStorageId, coverKey)
        const local = join(out, "covers", `${b._id}--${file}`)
        copyFileSync(join(exportDir, "_storage", file), local)
        covers.push({ key: coverKey, file: local, contentType: meta.contentType })
      } else {
        console.warn(`! cover file missing for "${b.title}" (${b.coverStorageId}); falling back to the auto cover`)
      }
    }
    insert("books", {
      id: sql(b._id),
      userId: sql(acct(b.userId)),
      title: sql(b.title),
      authors: json(b.authors ?? []),
      isbn: sql(b.isbn),
      coverId: b.coverUrlFallback ? "NULL" : sql(b.coverId), // legacy OL id only where nothing else exists
      coverUrlFallback: sql(b.coverUrlFallback),
      coverKey: sql(coverKey),
      workKey: sql(b.workKey),
      firstPublishYear: sql(b.firstPublishYear),
      pageCount: sql(b.pageCount),
      description: sql(b.description),
      categories: json(b.categories),
      subjects: json(b.subjects),
      averageRating: sql(b.averageRating),
      ratingsCount: sql(b.ratingsCount),
      ownership: sql(ownership),
      readStatus: sql(b.readStatus),
      rating: sql(b.rating),
      review: sql(b.review),
      startedAt: sql(b.startedAt),
      finishedAt: sql(b.finishedAt),
      addedAt: sql(Math.round(b.addedAt ?? b._creationTime)),
    })
  }

  const both = (a, b) => acct(a) && acct(b)
  for (const f of readTable("friendships")) {
    if (!both(f.requesterId, f.addresseeId)) continue
    insert("friendships", {
      id: sql(f._id),
      requesterId: sql(acct(f.requesterId)),
      addresseeId: sql(acct(f.addresseeId)),
      status: sql(f.status),
      createdAt: sql(Math.round(f.createdAt)),
      respondedAt: sql(f.respondedAt),
    })
  }

  for (const r of readTable("recommendations")) {
    if (!both(r.fromUserId, r.toUserId)) continue
    insert("recommendations", {
      id: sql(r._id),
      fromUserId: sql(acct(r.fromUserId)),
      toUserId: sql(acct(r.toUserId)),
      title: sql(r.title),
      authors: json(r.authors ?? []),
      isbn: sql(r.isbn),
      coverId: sql(r.coverId),
      coverUrlFallback: sql(r.coverUrlFallback),
      coverKey: sql(r.coverStorageId ? coverKeyOf.get(r.coverStorageId) : null), // only if the sender's book still has it
      workKey: sql(r.workKey),
      firstPublishYear: sql(r.firstPublishYear),
      pageCount: sql(r.pageCount),
      message: sql(r.message),
      status: sql(r.status),
      createdAt: sql(Math.round(r.createdAt)),
    })
  }

  const bookIds = new Set(books.filter((b) => acct(b.userId)).map((b) => b._id))
  for (const p of readTable("recPicks")) {
    if (!acct(p.userId)) continue
    const readNext = p.readNext && bookIds.has(p.readNext.bookId) ? p.readNext : null
    insert("recPicks", {
      userId: sql(acct(p.userId)),
      picks: json(p.picks ?? []),
      readNext: json(readNext),
      generatedAt: sql(p.generatedAt),
      error: sql(p.error),
    })
  }

  const dismissed = new Set()
  for (const d of readTable("dismissedBooks")) {
    if (!acct(d.userId) || dismissed.has(`${d.userId}|${d.key}`)) continue
    dismissed.add(`${d.userId}|${d.key}`)
    insert("dismissedBooks", { userId: sql(acct(d.userId)), key: sql(d.key), createdAt: sql(Math.round(d.createdAt)) })
  }

  writeFileSync(join(out, "import.sql"), lines.join("\n") + "\n")
  writeFileSync(join(out, "covers.json"), JSON.stringify(covers, null, 2) + "\n")
  writeFileSync(join(out, "links.txt"), links.join("\n") + "\n")

  const count = (t) => lines.filter((l) => l.startsWith(`INSERT INTO ${t} `)).length
  console.table(
    ["accounts", "users", "books", "friendships", "recommendations", "recPicks", "dismissedBooks", "passwordSetups"].map((t) => ({
      table: t,
      rows: count(t),
    })),
  )
  console.log(`Library books remapped: ${library}. Covers to upload: ${covers.length}.`)
  if (dropped.length) console.log(`Not imported (no email in mapping.json): ${dropped.join(", ")}`)
  console.log(`Wrote import.sql, covers.json and links.txt to ${out}`)
  process.exit(0)
}

// ── apply ────────────────────────────────────────────────────────────────────
if (mode === "apply") {
  const target = flag("target")
  if (target !== "local" && target !== "remote") die("--target local|remote is required")
  const where = `--${target}`
  const wrangler = (...args) => execFileSync("npx", ["wrangler", ...args], { stdio: "inherit" })
  wrangler("d1", "execute", "libralex-db", where, "--file", join(out, "import.sql"))
  const covers = JSON.parse(readFileSync(join(out, "covers.json"), "utf8"))
  for (const c of covers) {
    wrangler("r2", "object", "put", `libralex-covers/${c.key}`, where, "--file", c.file, "--content-type", c.contentType)
  }
  console.log(`Imported into ${target} D1 and put ${covers.length} covers in ${target} R2.`)
  process.exit(0)
}

die("Usage: convex-to-d1.mjs plan|build|apply --out <dir> [...]  (see the header comment)")
