-- Public wishlist sharing (lib/server/wishlist-share.ts): a revocable link anyone
-- can open without an account, plus "I'll get this" gift claims on it.

-- NULL while sharing is off. Turning sharing off clears it, so old links die.
ALTER TABLE users ADD COLUMN wishlistShareToken TEXT;
CREATE UNIQUE INDEX users_wishlistShareToken ON users(wishlistShareToken);

-- One claim per book. The owner never sees these (keeps gifts a surprise).
-- `secret` is handed to the claimer's browser so only they can undo it.
-- Removing the book (or "I got this" dropping a duplicate edition) drops its claim.
CREATE TABLE wishlistClaims (
  bookId TEXT PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
  secret TEXT NOT NULL UNIQUE,
  createdAt INTEGER NOT NULL
);
