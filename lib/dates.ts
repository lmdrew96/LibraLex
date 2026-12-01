// <input type="date"> bridges — always LOCAL, never UTC parsing, so a picked day
// never drifts by one across timezones/DST.

const MS_PER_DAY = 24 * 60 * 60 * 1000

/** ms-epoch → "YYYY-MM-DD" in local time (for an <input type="date"> value). */
export const toDateInput = (ms: number): string => {
  const d = new Date(ms)
  const mm = String(d.getMonth() + 1).padStart(2, "0")
  const dd = String(d.getDate()).padStart(2, "0")
  return `${d.getFullYear()}-${mm}-${dd}`
}

/** "YYYY-MM-DD" → ms-epoch at LOCAL midnight (avoids the UTC off-by-one of `new Date(str)`). */
export const fromDateInput = (value: string): number => {
  const [y, m, d] = value.split("-").map(Number)
  return new Date(y, m - 1, d).getTime()
}

/** A stored finish date → "YYYY-MM-DD" for the date picker. Picks made before
 *  v0.44.6 were stored as UTC midnight; reading those in local time shows the
 *  previous day west of UTC, so an exact UTC-midnight value is read as a UTC date.
 *  (Local midnight only equals UTC midnight in UTC±0, where both readings agree.) */
export const finishDateInputValue = (ms: number): string =>
  ms % MS_PER_DAY === 0 ? new Date(ms).toISOString().slice(0, 10) : toDateInput(ms)
