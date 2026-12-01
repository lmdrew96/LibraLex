"use client"

import { use, useEffect, useRef, useState } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { useConvexAuth, useMutation } from "convex/react"
import { toast } from "sonner"
import { UserPlus } from "lucide-react"
import type { FunctionReturnType } from "convex/server"
import { api } from "@/convex/_generated/api"
import { userMessage } from "@/lib/errors"
import { AppShell } from "@/components/app-shell"
import { FriendAvatar } from "@/components/friend-avatar"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"

export default function AddByCodePage({
  params,
}: {
  params: Promise<{ code: string }>
}) {
  const { code } = use(params)
  const lookup = useMutation(api.users.lookupProfileByCode)
  // The lookup already spent this visit's friend-code token, so the send goes
  // to the resolved profile instead of re-spending one on the code.
  const sendRequest = useMutation(api.friends.sendRequestToUser)
  const router = useRouter()
  const [sending, setSending] = useState(false)
  // undefined = looking up, null = no match. The lookup is a rate-limited
  // mutation, so it runs once per code (the ref guards StrictMode's double effect).
  const [profile, setProfile] = useState<FunctionReturnType<
    typeof api.users.lookupProfileByCode
  > | undefined>(undefined)
  const [lookupError, setLookupError] = useState<string | null>(null)
  const lookedUp = useRef<string | null>(null)
  // Wait for Convex to hold the Clerk token — on a fresh load (the usual way a
  // share link arrives) an early lookup goes out unauthenticated and fails.
  const { isAuthenticated } = useConvexAuth()

  useEffect(() => {
    if (!isAuthenticated || lookedUp.current === code) return
    lookedUp.current = code
    lookup({ code })
      .then(setProfile)
      .catch((err: unknown) => {
        setLookupError(userMessage(err, "Couldn't look up that code."))
        setProfile(null)
      })
  }, [code, lookup, isAuthenticated])

  const send = async () => {
    if (sending || !profile) return
    setSending(true)
    try {
      const { result } = await sendRequest({ userId: profile.userId })
      if (result === "not_found") {
        toast.error("No reader has that code.")
        setSending(false)
        return
      }
      toast.success(result === "accepted" ? "You're now friends!" : "Friend request sent.")
      router.push("/friends")
    } catch (err) {
      toast.error(userMessage(err, "Couldn't send request."))
      setSending(false)
    }
  }

  return (
    <AppShell>
      <div className="mx-auto max-w-md py-10">
        {profile === undefined ? (
          <div className="flex flex-col items-center gap-4 rounded-[24px] border border-lavender bg-card p-8 text-center">
            <Skeleton className="h-16 w-16 rounded-full" />
            <Skeleton className="h-7 w-40 rounded" />
            <Skeleton className="h-11 w-44 rounded-full" />
          </div>
        ) : profile === null ? (
          <div className="flex flex-col items-center gap-3 rounded-[24px] border border-dashed border-lavender bg-card/50 p-8 text-center">
            <h1 className="text-2xl font-semibold text-ink">
              {lookupError ? "Couldn't check that code" : "That code didn't match"}
            </h1>
            <p className="max-w-sm text-teal">
              {lookupError ??
                "This friend code isn't valid, or it's your own. Double-check it and try adding from the Friends page."}
            </p>
            <Button asChild variant="calm" size="sm" className="mt-1">
              <Link href="/friends">Go to Friends</Link>
            </Button>
          </div>
        ) : (
          <div className="flex flex-col items-center gap-4 rounded-[24px] border border-lavender bg-card p-8 text-center">
            <FriendAvatar
              name={profile.displayName}
              avatarUrl={profile.avatarUrl}
              size="lg"
            />
            <div>
              <h1 className="text-2xl font-semibold text-ink">{profile.displayName}</h1>
              <p className="mt-1 text-teal">wants to swap shelves with you</p>
            </div>
            <Button onClick={send} disabled={sending} className="mt-1">
              <UserPlus className="h-5 w-5" />
              Send friend request
            </Button>
            <Link href="/friends" className="text-sm text-teal underline-offset-4 hover:underline">
              Not now
            </Link>
          </div>
        )}
      </div>
    </AppShell>
  )
}
