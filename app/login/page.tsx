import type { Metadata } from "next"
import Link from "next/link"
import { AuthForm, AuthPage } from "@/components/auth-form"

export const metadata: Metadata = { title: "Sign in" }

export default function LoginPage() {
  return (
    <AuthPage>
      <AuthForm
        mode="signin"
        footer={
          <>
            New here?{" "}
            <Link href="/signup" className="font-medium text-ink underline underline-offset-4">
              Create an account
            </Link>
          </>
        }
      />
    </AuthPage>
  )
}
