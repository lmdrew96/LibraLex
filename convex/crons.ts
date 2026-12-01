import { cronJobs } from "convex/server"
import { internal } from "./_generated/api"

// Scheduled jobs. Keep daily / low-frequency background work here.
const crons = cronJobs()

// Embed any book that slipped through add-time enrichment (a Gemini hiccup, or a
// row that predates server-side enrichment) — small hourly batches, so unembedded
// books still reach the taste vector and vector recs without a manual backfill.
crons.hourly("embed-missing-books", { minuteUTC: 17 }, internal.shelfAdd.embedMissing, {})

// Re-enrich books that still have no description — mostly new releases whose
// catalog data shows up months after publication. Monthly is plenty; the job
// pages through the table on its own (shelfAdd.retryMissingDetails).
crons.monthly(
  "retry-missing-book-details",
  { day: 3, hourUTC: 10, minuteUTC: 23 },
  internal.shelfAdd.retryMissingDetails,
  {},
)

export default crons
