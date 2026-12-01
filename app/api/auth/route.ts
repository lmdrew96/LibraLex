import {
  MIN_PASSWORD_LENGTH,
  SESSION_COOKIE,
  clearedCookie,
  clientIp,
  consumePasswordSetup,
  createAccount,
  createSession,
  destroySession,
  getAccount,
  getAccountById,
  normalizeEmail,
  publicAccount,
  readCookie,
  requestUserId,
  sessionCookie,
  verifyPassword,
} from "@/lib/server/auth"
import { createProfile } from "@/lib/server/social"
import { limit, resetLimit } from "@/lib/server/rate-limit"

// Sign-up, sign-in, sign-out and set-password (ported from Kindling's
// app/api/auth/route.ts). One POST endpoint keyed by `action`.

const json = (body: unknown, init?: ResponseInit): Response => Response.json(body, init)
const fail = (error: string, status = 400): Response => Response.json({ error }, { status })

/** Identical for "no such email" and "wrong password", so this can't enumerate accounts. */
const BAD_CREDENTIALS = "Email or password is incorrect."
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/

export async function POST(req: Request): Promise<Response> {
  let body: Record<string, unknown>
  try {
    body = (await req.json()) as Record<string, unknown>
  } catch {
    return fail("Malformed request.")
  }
  const action = String(body.action ?? "")

  // ── Session reads, no credentials involved ────────────────────────────────

  if (action === "me") {
    const id = await requestUserId(req)
    const account = id ? await getAccountById(id) : null
    return json({ account: account ? publicAccount(account) : null })
  }

  if (action === "logout") {
    await destroySession(readCookie(req, SESSION_COOKIE))
    return json({ account: null }, { headers: { "Set-Cookie": clearedCookie() } })
  }

  const password = String(body.password ?? "")
  const ip = clientIp(req)

  // ── Set-password link (imported accounts, lost passwords) ─────────────────

  if (action === "setPassword") {
    if (password.length < MIN_PASSWORD_LENGTH) return fail(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`)
    if (!(await limit("signInIp", ip)).ok) return fail("Too many attempts. Try again in a few minutes.", 429)
    const accountId = await consumePasswordSetup(String(body.token ?? ""), password)
    if (!accountId) return fail("That link has expired or was already used. Ask for a new one.", 410)
    const account = await getAccountById(accountId)
    const sid = await createSession(accountId)
    return json({ account: account ? publicAccount(account) : null }, { headers: { "Set-Cookie": sessionCookie(sid) } })
  }

  // ── Credentialed actions ──────────────────────────────────────────────────

  const email = normalizeEmail(String(body.email ?? ""))
  if (!EMAIL_RE.test(email)) return fail("Enter a valid email address.")

  if (action === "signup") {
    if (password.length < MIN_PASSWORD_LENGTH) return fail(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`)
    const displayName = String(body.displayName ?? "").trim()
    if (!displayName) return fail("Tell us what to call you.")
    if (!(await limit("signUp", ip)).ok) return fail("Too many sign-ups from here. Try again in a few minutes.", 429)
    // Signup deliberately DOES reveal that an address is taken, unlike login:
    // the alternative is a user who cannot tell why their account won't create.
    if (await getAccount(email)) return fail("An account with that email already exists. Sign in instead.", 409)

    const account = await createAccount(email, password)
    await createProfile(account.id, displayName)
    const sid = await createSession(account.id)
    return json({ account: publicAccount(account) }, { headers: { "Set-Cookie": sessionCookie(sid) } })
  }

  if (action === "login") {
    if (!(await limit("signInIp", ip)).ok) return fail("Too many attempts. Try again in a few minutes.", 429)
    if (!(await limit("signInEmail", email)).ok) {
      return fail("Too many attempts for that account. Try again in a few minutes.", 429)
    }
    const account = await getAccount(email)
    if (!account || !(await verifyPassword(account, password))) return fail(BAD_CREDENTIALS, 401)
    await resetLimit("signInEmail", email)
    const sid = await createSession(account.id)
    return json({ account: publicAccount(account) }, { headers: { "Set-Cookie": sessionCookie(sid) } })
  }

  return fail("Unknown action.")
}
