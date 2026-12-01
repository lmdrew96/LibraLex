import { afterEach, describe, expect, it } from "vitest"
import { finishDateInputValue, fromDateInput, toDateInput } from "./dates"

// Date-input math is LOCAL-calendar-day arithmetic, so the bugs it can grow are
// timezone/DST drift. Node re-reads process.env.TZ on each Date call (via tzset),
// so swapping the zone around a block genuinely exercises a different offset.
const ORIGINAL_TZ = process.env.TZ
const withTZ = (tz: string, fn: () => void): void => {
  process.env.TZ = tz
  try {
    fn()
  } finally {
    process.env.TZ = ORIGINAL_TZ
  }
}
afterEach(() => {
  process.env.TZ = ORIGINAL_TZ
})

// A range of offsets: UTC, US Eastern (DST), India (+5:30, no DST), and +14.
const ZONES = ["UTC", "America/New_York", "Asia/Kolkata", "Pacific/Kiritimati"]

describe("date-input bridges", () => {
  it("round-trips YYYY-MM-DD at LOCAL midnight in every zone (no UTC off-by-one)", () => {
    for (const tz of ZONES)
      withTZ(tz, () => {
        const ms = fromDateInput("2025-06-15")
        expect(toDateInput(ms)).toBe("2025-06-15")
        const d = new Date(ms)
        expect(d.getHours()).toBe(0)
        expect(d.getFullYear()).toBe(2025)
        expect(d.getMonth()).toBe(5) // June (0-indexed)
        expect(d.getDate()).toBe(15)
      })
  })
})

describe("finishDateInputValue", () => {
  it("round-trips a picked local date", () => {
    expect(finishDateInputValue(fromDateInput("2026-03-10"))).toBe("2026-03-10")
  })

  it("reads legacy UTC-midnight picks as their UTC date", () => {
    expect(finishDateInputValue(Date.UTC(2026, 2, 10))).toBe("2026-03-10")
  })
})
