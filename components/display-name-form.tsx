"use client"

import { useState, type FormEvent } from "react"
import { toast } from "sonner"
import { useRpc } from "@/lib/api"
import { userMessage } from "@/lib/errors"
import { Button } from "@/components/ui/button"

/** Settings → Your name. Saves on submit; the button only wakes up on a change. */
export function DisplayNameForm({ current }: { current: string }) {
  const save = useRpc("users.setDisplayName")
  const [name, setName] = useState(current)
  const [busy, setBusy] = useState(false)
  const changed = name.trim() !== current && name.trim().length > 0

  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault()
    if (!changed || busy) return
    setBusy(true)
    try {
      await save({ displayName: name.trim() })
      toast.success("Name saved.")
    } catch (err) {
      toast.error(userMessage(err, "Couldn't save your name."))
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={submit} className="flex max-w-sm gap-2">
      <input
        aria-label="Your name"
        value={name}
        onChange={(e) => setName(e.target.value)}
        maxLength={80}
        autoComplete="name"
        className="h-11 min-w-0 flex-1 rounded-xl border border-lavender bg-surface px-3 text-base text-ink focus:border-teal focus:outline-none focus:ring-2 focus:ring-teal/30"
      />
      <Button type="submit" size="md" disabled={!changed || busy}>
        Save
      </Button>
    </form>
  )
}
