// Builds the categorization request for the AI and validates its answer. Pure.
import type { Account, BankItem, Suggestion } from "./bank";

const USABLE = new Set(["Expense", "Other Expense", "Cost of Goods Sold", "Income", "Other Income", "Other Current Asset", "Fixed Asset", "Other Asset",
  "Other Current Liability", "Long Term Liability", "Equity", "Credit Card", "Bank"]);
export function aiAccounts(accounts: Account[], exclude: Set<string>) {
  return accounts.filter(a => a.active && USABLE.has(a.type) && !exclude.has(a.id));
}
export const AI_SYSTEM = `You are an experienced US small-business bookkeeper. For each bank or credit card line, pick the single best account from the chart of accounts provided.
Rules:
- Use only account ids from the list. If nothing fits or you are unsure, use null.
- Money out of a bank or card is usually an expense, cost of goods sold, an asset purchase, a loan or card payment, or an owner draw. Money in is usually income, a refund, a loan, or an owner contribution.
- Payments to a credit card or loan, and transfers between the business's own accounts, should go to that balance-sheet account, not to an expense.
- Refunds from a vendor go back to the account the purchase would use.
- Confidence: 0.9+ only when the description clearly names what it is; 0.5-0.8 for a reasonable guess; below 0.5 means a person should decide.
- Reason: at most 15 words, plain English.
Reply with JSON only, no prose: {"results":[{"k":"<line key>","accountId":"<id or null>","confidence":<0-1>,"reason":"<text>"}]}`;
export function aiUserMessage(items: BankItem[], accounts: Account[], companyHint: string | null) {
  const chart = accounts.map(a => `${a.id}\t${a.fullName}\t${a.type}`).join("\n");
  const lines = items.map(i => JSON.stringify({ k: i.key, date: i.date, amount: i.amount, direction: i.direction === "in" ? "money in" : "money out",
    account: `${i.bankAccountName} (${i.bankKind})`, description: i.description.slice(0, 200), payee: i.payeeName ?? undefined })).join("\n");
  return `${companyHint ? `Business: ${companyHint}\n\n` : ""}Chart of accounts (id, name, type):\n${chart}\n\nLines:\n${lines}`;
}
/** Parses the AI reply. Anything malformed, unknown or not in the allowed chart is dropped. */
export function parseAiReply(text: string, items: BankItem[], allowed: Account[]): Map<string, Suggestion> {
  const out = new Map<string, Suggestion>();
  const start = text.indexOf("{"), end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return out;
  let data: unknown;
  try { data = JSON.parse(text.slice(start, end + 1)); } catch { return out; }
  const results = (data as { results?: unknown }).results;
  if (!Array.isArray(results)) return out;
  const keys = new Set(items.map(i => i.key)), ok = new Set(allowed.map(a => a.id));
  for (const r of results as Record<string, unknown>[]) {
    const k = typeof r.k === "string" ? r.k : "", id = typeof r.accountId === "string" ? r.accountId : null;
    const c = typeof r.confidence === "number" && Number.isFinite(r.confidence) ? Math.max(0, Math.min(1, r.confidence)) : 0;
    if (!keys.has(k) || !id || !ok.has(id) || out.has(k)) continue;
    const reason = typeof r.reason === "string" ? r.reason.replace(/\s+/g, " ").slice(0, 160) : "";
    out.set(k, { kind: "categorize", accountId: id, confidence: Math.round(Math.min(c, 0.9) * 100) / 100, source: "ai", reason: reason || "AI suggestion" });
  }
  return out;
}

// ---- mapping firm categories to a client's accounts ----
export const AI_MAP_SYSTEM = `You map a bookkeeping firm's standard categories to one client's chart of accounts.
For each category, pick the single client account where that kind of transaction belongs, or null if none fits.
Use only account ids from the list. Several categories may share one account (e.g. Meals and Travel both to "Travel & Entertainment").
Reply with JSON only: {"results":[{"c":"<category id>","accountId":"<id or null>","reason":"<at most 12 words>"}]}`;
export function aiMapMessage(categories: { id: string; name: string; line: string }[], accounts: Account[]) {
  return `Categories (id, name, reporting line):\n${categories.map(c => `${c.id}\t${c.name}\t${c.line}`).join("\n")}\n\nClient accounts (id, name, type):\n${accounts.map(a => `${a.id}\t${a.fullName}\t${a.type}`).join("\n")}`;
}
export function parseAiMap(text: string, categoryIds: Set<string>, accounts: Account[]): Map<string, { accountId: string; reason: string }> {
  const out = new Map<string, { accountId: string; reason: string }>();
  const start = text.indexOf("{"), end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return out;
  let data: unknown; try { data = JSON.parse(text.slice(start, end + 1)); } catch { return out; }
  const ok = new Set(accounts.map(a => a.id));
  for (const r of ((data as { results?: unknown }).results ?? []) as Record<string, unknown>[]) {
    const c = typeof r.c === "string" ? r.c : "", id = typeof r.accountId === "string" ? r.accountId : "";
    if (categoryIds.has(c) && ok.has(id) && !out.has(c)) out.set(c, { accountId: id, reason: typeof r.reason === "string" ? r.reason.slice(0, 120) : "AI suggestion" });
  }
  return out;
}
