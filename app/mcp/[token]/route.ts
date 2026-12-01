import { handleMcp, mcpPreflight } from "@/lib/server/mcp"

// The claude.ai LibraLex connector: https://libra.adhdesigns.dev/mcp/<token>.
// Same URL as before the move off Convex, so connectors already set up keep working.
export async function POST(req: Request): Promise<Response> {
  return handleMcp(req)
}

export async function OPTIONS(): Promise<Response> {
  return mcpPreflight()
}
