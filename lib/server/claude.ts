import "server-only"
import Anthropic from "@anthropic-ai/sdk"

// The app's single Claude config. Every Claude call (recommendations, "Ask for a
// book", the MCP recommend_books tool) goes through lib/server/picks.ts, which
// uses this model. Change it here and nowhere else.
export const CLAUDE_MODEL = "claude-haiku-5-5"

/** Needs the ANTHROPIC_API_KEY Worker secret (or .dev.vars locally). */
export const claudeClient = (): Anthropic => {
  const apiKey = process.env.ANTHROPIC_API_KEY
  if (!apiKey) throw new Error("ANTHROPIC_API_KEY isn't set.")
  return new Anthropic({ apiKey })
}
