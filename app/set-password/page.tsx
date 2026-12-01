import type { Metadata } from "next"
import Link from "next/link"
import { AuthForm, AuthPage } from "@/components/auth-form"

export const metadata: Metadata = { title: "Set your password" }

// Reached from a one-time link (/set-password?token=…) printed by the import
// script for each moved account, or re-issued for a lost password.
export default async function SetPasswordPage({ searchParams }: { searchParams: Promise<{ token?: string }> }) {
  const { token } = await searchParams
  return (
    <AuthPage>
      {token ? (
        <AuthForm mode="setPassword" token={token} />
      ) : (
        <p className="max-w-sm text-center text-teal">
          This page needs the link you were sent.{" "}
          <Link href="/login" className="font-medium text-ink underline underline-offset-4">
            Sign in
          </Link>{" "}
          instead?
        </p>
      )}
    </AuthPage>
  )
}
