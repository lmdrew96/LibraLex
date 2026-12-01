"use client"

import { useState, type FormEvent, type ReactNode } from "react"
import { Loader2 } from "lucide-react"
import { userMessage } from "@/lib/errors"
import { afterAuthPath, MIN_PASSWORD_LENGTH, setPassword, signIn, signUp } from "@/lib/auth-client"
import { Button } from "@/components/ui/button"

// Sign in, sign up, and set-password (an imported account's first visit, or a
// re-issued link). One form, three modes. Inputs are text-base (16px) so iPhone
// Safari doesn't zoom on focus.

type Mode = "signin" | "signup" | "setPassword"

const COPY: Record<Mode, { title: string; button: string; busy: string }> = {
  signin: { title: "Sign in", button: "Sign in", busy: "Signing in…" },
  signup: { title: "Create your account", button: "Create account", busy: "Creating…" },
  setPassword: { title: "Set your password", button: "Set password", busy: "Saving…" },
}

const inputClass =
  "h-12 w-full rounded-xl border border-lavender bg-surface px-3 text-base text-ink placeholder:text-teal/80 focus:border-teal focus:outline-none focus:ring-2 focus:ring-teal/30"

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1.5 text-sm">
      <span className="font-medium text-teal">{label}</span>
      {children}
    </label>
  )
}

export function AuthForm({ mode, token, footer }: { mode: Mode; token?: string; footer?: ReactNode }) {
  const [email, setEmail] = useState("")
  const [name, setName] = useState("")
  const [password, setPasswordValue] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const copy = COPY[mode]

  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault()
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      if (mode === "signin") await signIn(email, password)
      else if (mode === "signup") await signUp(email, password, name)
      else await setPassword(token ?? "", password)
      // Full load: every query starts fresh under the new session.
      window.location.assign(afterAuthPath())
    } catch (err) {
      setError(userMessage(err, "Something went wrong. Try again."))
      setBusy(false)
    }
  }

  return (
    <form onSubmit={submit} className="flex w-full max-w-sm flex-col gap-4 rounded-[24px] border border-lavender bg-card p-6">
      <h2 className="text-2xl">{copy.title}</h2>
      {mode === "signup" && (
        <Field label="Your name">
          <input className={inputClass} value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" required maxLength={80} />
        </Field>
      )}
      {mode !== "setPassword" && (
        <Field label="Email">
          <input
            className={inputClass}
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            autoComplete="email"
            required
          />
        </Field>
      )}
      <Field label={mode === "signin" ? "Password" : `Password (at least ${MIN_PASSWORD_LENGTH} characters)`}>
        <input
          className={inputClass}
          type="password"
          value={password}
          onChange={(e) => setPasswordValue(e.target.value)}
          autoComplete={mode === "signin" ? "current-password" : "new-password"}
          minLength={mode === "signin" ? undefined : MIN_PASSWORD_LENGTH}
          required
        />
      </Field>
      {error && (
        <p role="alert" className="text-sm font-medium text-[var(--color-overdue)]">
          {error}
        </p>
      )}
      <Button type="submit" disabled={busy} className="w-full">
        {busy && <Loader2 className="h-4 w-4 animate-spin" />}
        {busy ? copy.busy : copy.button}
      </Button>
      {footer && <div className="text-center text-sm text-teal">{footer}</div>}
    </form>
  )
}

/** The page frame around the form: wordmark + tagline, centered. */
export function AuthPage({ children }: { children: ReactNode }) {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-8 bg-surface px-6 py-12">
      <div className="text-center">
        <h1 className="text-5xl">LibraLex</h1>
        <p className="mt-2 text-teal">Your shelf, digitized.</p>
      </div>
      {children}
    </main>
  )
}
