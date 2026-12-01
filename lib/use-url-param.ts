"use client"

import { useCallback } from "react"
import { usePathname, useRouter, useSearchParams } from "next/navigation"

/**
 * A string-union UI state (filter, sort, tab) kept in the URL query, so a reload
 * or Back from a book page lands on the same view. Changes REPLACE the history
 * entry: flipping filters shouldn't stack Back presses. The default value is
 * left out of the URL to keep links clean.
 */
export const useUrlParam = <T extends string>(
  key: string,
  allowed: readonly T[],
  fallback: T,
): [T, (next: T) => void] => {
  const params = useSearchParams()
  const router = useRouter()
  const pathname = usePathname()
  const raw = params.get(key)
  const value = raw !== null && (allowed as readonly string[]).includes(raw) ? (raw as T) : fallback

  const set = useCallback(
    (next: T) => {
      const qs = new URLSearchParams(params.toString())
      if (next === fallback) qs.delete(key)
      else qs.set(key, next)
      const query = qs.toString()
      router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false })
    },
    [params, router, pathname, key, fallback],
  )

  return [value, set]
}
