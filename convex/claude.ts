import Anthropic from "@anthropic-ai/sdk"

// The app's single Claude config. Every Claude call (recommendations, "Ask for a
// book", the MCP recommend_books tool) goes through convex/picks.ts, which uses
// this model. Change it here and nowhere else.
export const CLAUDE_MODEL = "claude-haiku-5-5"

/** A client for the Convex runtime. Needs ANTHROPIC_API_KEY on the Convex
 *  deployment (`npx convex env set ANTHROPIC_API_KEY …`, once per deployment). */
export const claudeClient = (): Anthropic => {
  const apiKey = process.env.ANTHROPIC_API_KEY
  if (!apiKey) throw new Error("ANTHROPIC_API_KEY isn't set on this Convex deployment.")
  return new Anthropic({ apiKey })
}
