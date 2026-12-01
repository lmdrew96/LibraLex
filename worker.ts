// The Worker entry (wrangler.jsonc "main"). Re-uses OpenNext's generated fetch
// handler and adds the Cron Trigger handler, per
// https://opennext.js.org/cloudflare/howtos/custom-worker.
//
// scheduled() runs outside a request, where OpenNext's getCloudflareContext()
// (and so lib/server/db) isn't available. So it calls the app's own cron route
// through the same fetch handler — no network hop — authenticated by the
// CRON_SECRET Worker secret, since the route is otherwise reachable from outside.

// @ts-ignore `.open-next/worker.js` is generated at build time
import { default as handler } from "./.open-next/worker.js"

type Env = CloudflareEnv & { CRON_SECRET?: string }

export default {
  fetch: handler.fetch,

  async scheduled(event, env, ctx) {
    if (!env.CRON_SECRET) {
      console.error(`cron ${event.cron}: CRON_SECRET isn't set, so the job can't run`)
      return
    }
    const res = await handler.fetch(
      new Request("https://libra.adhdesigns.dev/api/cron", {
        method: "POST",
        headers: { "x-cron-secret": env.CRON_SECRET },
      }),
      env,
      ctx,
    )
    console.log(`cron ${event.cron}: ${res.status} ${await res.text()}`)
  },
} satisfies ExportedHandler<Env>
