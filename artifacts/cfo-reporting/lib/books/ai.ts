import "server-only";
import type { Account, BankItem, Suggestion } from "./bank";
import { AI_SYSTEM, aiAccounts, aiUserMessage, parseAiReply } from "./ai-prompt";

export const aiAvailable = () => (process.env.ANTHROPIC_API_KEY ?? "").trim().length > 20;
const MODEL = () => process.env.BOOKS_AI_MODEL?.trim() || "claude-haiku-5-5";
/** AI suggestions for lines that rules, matches and history could not explain. Sends only the line details and the chart of accounts. */
export async function aiSuggest(items: BankItem[], accounts: Account[], exclude: Set<string>, companyHint: string | null): Promise<{ suggestions: Map<string, Suggestion>; error: string | null }> {
  const all = new Map<string, Suggestion>();
  if (!items.length || !aiAvailable()) return { suggestions: all, error: null };
  const allowed = aiAccounts(accounts, exclude);
  let error: string | null = null;
  for (let i = 0; i < items.length; i += 40) {
    const batch = items.slice(i, i + 40);
    try {
      const res = await fetch("https://api.anthropic.com/v1/messages", { method: "POST", signal: AbortSignal.timeout(90_000),
        headers: { "x-api-key": process.env.ANTHROPIC_API_KEY!.trim(), "anthropic-version": "2023-06-01", "content-type": "application/json" },
        body: JSON.stringify({ model: MODEL(), max_tokens: 4000, temperature: 0, system: AI_SYSTEM, messages: [{ role: "user", content: aiUserMessage(batch, allowed, companyHint) }] }) });
      if (!res.ok) { error = res.status === 401 ? "The AI key was rejected. Check ANTHROPIC_API_KEY in Secrets." : `AI suggestions are unavailable right now (${res.status}).`; break; }
      const body = await res.json() as { content?: { type: string; text?: string }[] };
      const text = (body.content ?? []).filter(c => c.type === "text").map(c => c.text ?? "").join("");
      for (const [k, v] of parseAiReply(text, batch, allowed)) all.set(k, v);
    } catch { error = "AI suggestions timed out. History and rules were still applied."; break; }
  }
  return { suggestions: all, error };
}
