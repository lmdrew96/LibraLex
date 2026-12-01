-- LibraLex on D1 (replaces convex/schema.ts; see CONVEX-TO-CLOUDFLARE-SPEC.md).
-- Conventions: ids are TEXT (imported rows keep their Convex _id, so existing
-- /book/<id> and /friends/<id> URLs keep working; new rows use randomUUID).
-- Timestamps are ms-epoch INTEGERs. Arrays and objects are JSON TEXT.
-- Every user-keyed column holds the account id (accounts.id) — no issuer prefix.

-- ── Auth (hand-rolled, ported from Kindling's lib/auth.ts) ─────────────────────
CREATE TABLE accounts (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,          -- normalized (trimmed, lowercased)
  passwordHash TEXT,                   -- base64; NULL until the set-password link is used
  salt TEXT,
  iterations INTEGER,
  hash TEXT,                           -- e.g. "SHA-256"
  createdAt INTEGER NOT NULL
);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,                 -- opaque 32-byte base64url session id (the cookie value)
  accountId TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  expiresAt INTEGER NOT NULL
);
CREATE INDEX sessions_account ON sessions(accountId);
CREATE INDEX sessions_expires ON sessions(expiresAt);

-- One-time set-password links (printed by the import script, or re-issued for a
-- lost password). Single use: the row is deleted when the password is set.
CREATE TABLE passwordSetups (
  token TEXT PRIMARY KEY,
  accountId TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  expiresAt INTEGER NOT NULL
);

-- ── Profiles ───────────────────────────────────────────────────────────────────
CREATE TABLE users (
  id TEXT PRIMARY KEY,                 -- profile id: the URL-safe handle in /friends/<id>
  userId TEXT NOT NULL UNIQUE REFERENCES accounts(id) ON DELETE CASCADE,
  displayName TEXT NOT NULL,
  avatarUrl TEXT,
  friendCode TEXT NOT NULL UNIQUE,     -- e.g. "SHELF-7K2QABCD"
  timeZone TEXT,                       -- IANA zone, for the MCP "read this year"
  mcpToken TEXT UNIQUE,                -- bearer secret for /mcp/<token>
  hiddenShelves TEXT,                  -- JSON array of "owned" | "wishlist" | "none"
  onboardingDismissedAt INTEGER,
  createdAt INTEGER NOT NULL
);

-- ── Books (bibliographic fields + the shelf relationship, one row) ────────────
CREATE TABLE books (
  id TEXT PRIMARY KEY,
  userId TEXT NOT NULL,
  title TEXT NOT NULL,
  authors TEXT NOT NULL,               -- JSON array
  isbn TEXT,
  coverId INTEGER,                     -- legacy Open Library cover_i, only where nothing else exists
  coverUrlFallback TEXT,               -- Google Books thumbnail (the primary cover source)
  coverKey TEXT,                       -- R2 key of a user-uploaded cover (was coverStorageId)
  workKey TEXT,                        -- Google Books volume id
  firstPublishYear INTEGER,
  pageCount INTEGER,
  description TEXT,
  categories TEXT,                     -- JSON array
  subjects TEXT,                       -- JSON array
  averageRating REAL,
  ratingsCount INTEGER,
  ownership TEXT NOT NULL CHECK (ownership IN ('owned', 'wishlist', 'none')),
  readStatus TEXT NOT NULL CHECK (readStatus IN ('unread', 'reading', 'read')),
  rating INTEGER CHECK (rating BETWEEN 1 AND 5),
  review TEXT,
  startedAt INTEGER,
  finishedAt INTEGER,
  addedAt INTEGER NOT NULL
);
CREATE INDEX books_user ON books(userId, addedAt);
CREATE INDEX books_user_ownership ON books(userId, ownership);
CREATE INDEX books_user_readStatus ON books(userId, readStatus);
CREATE INDEX books_workKey ON books(workKey);
CREATE INDEX books_isbn ON books(isbn);

-- ── Social ─────────────────────────────────────────────────────────────────────
CREATE TABLE friendships (
  id TEXT PRIMARY KEY,
  requesterId TEXT NOT NULL,
  addresseeId TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'accepted')),
  createdAt INTEGER NOT NULL,
  respondedAt INTEGER,
  UNIQUE (requesterId, addresseeId)
);
CREATE INDEX friendships_addressee ON friendships(addresseeId);

-- A friend-sent rec carries its own book snapshot, so it stands alone even if the
-- sender later removes the book.
CREATE TABLE recommendations (
  id TEXT PRIMARY KEY,
  fromUserId TEXT NOT NULL,
  toUserId TEXT NOT NULL,
  title TEXT NOT NULL,
  authors TEXT NOT NULL,               -- JSON array
  isbn TEXT,
  coverId INTEGER,
  coverUrlFallback TEXT,
  coverKey TEXT,                       -- the sender's uploaded cover; may be gone later (fall back)
  workKey TEXT,
  firstPublishYear INTEGER,
  pageCount INTEGER,
  message TEXT,
  status TEXT NOT NULL CHECK (status IN ('unread', 'read')),
  createdAt INTEGER NOT NULL
);
CREATE INDEX recommendations_recipient ON recommendations(toUserId, status, createdAt);

-- ── Recommendations engine (lib/server/picks.ts) ──────────────────────────────
CREATE TABLE recPicks (
  userId TEXT PRIMARY KEY,
  picks TEXT NOT NULL,                 -- JSON array of picks (title, authors, …, reason)
  readNext TEXT,                       -- JSON { bookId, reason }
  generatedAt INTEGER,
  generatingSince INTEGER,
  staleSince INTEGER,
  error TEXT
);

CREATE TABLE dismissedBooks (
  userId TEXT NOT NULL,
  key TEXT NOT NULL,                   -- bookKey() identity
  createdAt INTEGER NOT NULL,
  PRIMARY KEY (userId, key)
);

-- ── Rate limits (token buckets; replaces @convex-dev/rate-limiter) ─────────────
CREATE TABLE rateLimits (
  bucket TEXT PRIMARY KEY,             -- "<name>:<key>"
  tokens REAL NOT NULL,
  updatedAt INTEGER NOT NULL
);
