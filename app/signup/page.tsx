import type { Metadata } from "next"
import Link from "next/link"
import { AuthForm, AuthPage } from "@/components/auth-form"

export const metadata: Metadata = { title: "Create an account" }

export default function SignupPage() {
  return (
    <AuthPage>
      <AuthForm
        mode="signup"
        footer={
          <>
            Already have an account?{" "}
            <Link href="/login" className="font-medium text-ink underline underline-offset-4">
              Sign in
            </Link>
          </>
        }
      />
    </AuthPage>
  )
}
