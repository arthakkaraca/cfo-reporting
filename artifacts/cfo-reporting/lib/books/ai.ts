import "server-only";
import type { Account, BankItem, Suggestion } from "./bank";
import { AI_SYSTEM, aiAccounts, aiUserMessage, parseAiReply } from "./ai-prompt";

export const aiAvailable = () => (process.env.ANTHROPIC_API_KEY ?? "").trim().length > 20;
const MODEL = () => process.env.BOOKS_AI_MODEL?.trim() || "claude-haiku-5-5";
/** One request to the model; returns its text, or an error message. */
export async function callModel(system: string, user: string, maxTokens = 4000): Promise<{ text: string; error: string | null }> {
  if (!aiAvailable()) return { text: "", error: "AI is not set up (no ANTHROPIC_API_KEY)." };
  try {
    const res = await fetch("https://api.anthropic.com/v1/messages", { method: "POST", signal: AbortSignal.timeout(90_000),
      headers: { "x-api-key": process.env.ANTHROPIC_API_KEY!.trim(), "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({ model: MODEL(), max_tokens: maxTokens, temperature: 0, system, messages: [{ role: "user", content: user }] }) });
    if (!res.ok) return { text: "", error: res.status === 401 ? "The AI key was rejected. Check ANTHROPIC_API_KEY in Secrets." : `AI is unavailable right now (${res.status}).` };
    const body = await res.json() as { content?: { type: string; text?: string }[] };
    return { text: (body.content ?? []).filter(c => c.type === "text").map(c => c.text ?? "").join(""), error: null };
  } catch { return { text: "", error: "The AI request timed out." }; }
}
/** AI suggestions for lines that rules, matches and history could not explain. Sends only the line details and the chart of accounts. */
export async function aiSuggest(items: BankItem[], accounts: Account[], exclude: Set<string>, companyHint: string | null): Promise<{ suggestions: Map<string, Suggestion>; error: string | null }> {
  const all = new Map<string, Suggestion>();
  if (!items.length || !aiAvailable()) return { suggestions: all, error: null };
  const allowed = aiAccounts(accounts, exclude);
  let error: string | null = null;
  for (let i = 0; i < items.length; i += 40) {
    const batch = items.slice(i, i + 40);
    const r = await callModel(AI_SYSTEM, aiUserMessage(batch, allowed, companyHint));
    if (r.error) { error = r.error; break; }
    for (const [k, v] of parseAiReply(r.text, batch, allowed)) all.set(k, v);
  }
  return { suggestions: all, error };
}
