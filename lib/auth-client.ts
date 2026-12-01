"use client"

// Browser side of /api/auth (app/api/auth/route.ts): sign-up, sign-in, sign-out
// and set-password. Each returns the server's user-facing error as a thrown
// ApiError, so forms can show it as-is.

import { ApiError } from "@/lib/api"

const authCall = async (body: Record<string, unknown>): Promise<void> => {
  const res = await fetch("/api/auth", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string }
    throw new ApiError(data.error ?? "Something went wrong. Try again.", res.status)
  }
}

export const signIn = (email: string, password: string): Promise<void> => authCall({ action: "login", email, password })

export const signUp = (email: string, password: string, displayName: string): Promise<void> =>
  authCall({ action: "signup", email, password, displayName })

export const setPassword = (token: string, password: string): Promise<void> => authCall({ action: "setPassword", token, password })

/** Sign out and go to /login with a full page load, so no cached data lingers. */
export const signOut = async (): Promise<void> => {
  await authCall({ action: "logout" })
  window.location.assign("/login")
}

/** Where to go after signing in: ?redirect_url if it's a same-site path, else home. */
export const afterAuthPath = (): string => {
  const dest = new URLSearchParams(window.location.search).get("redirect_url")
  return dest && dest.startsWith("/") && !dest.startsWith("//") ? dest : "/"
}

export const MIN_PASSWORD_LENGTH = 10 // mirrors lib/server/auth.ts
