// Firm standard categories, firm-wide vendor rules, per-client mapping of categories to that client's accounts,
// and the accuracy test. Pure: no I/O.
import { fromHistory, fromRules, isBankish, itemsFromWhere, normalizeDesc, suggestAll, type Account, type BankItem, type Direction, type HistoryModel, type Rule, type Suggestion } from "./bank";

export type CategoryKind = "income" | "cogs" | "expense" | "other" | "balance";
export type Category = { id: string; key: string; name: string; kind: CategoryKind; direction: Direction | "both"; line: string; synonyms: string[]; position: number; active: boolean };
export type FirmRule = { id: string; contains: string; direction: Direction | null; categoryId: string };
export type MapEntry = { categoryId: string; accountId: string | null; source: "name" | "history" | "ai" | "user"; confirmed: boolean; confidence: number; reason: string };

type Seed = [key: string, name: string, kind: CategoryKind, direction: Direction | "both", line: string, synonyms: string[]];
/** Draft list: everyday categories, each under a Management P&L reporting line (or a balance sheet area). Firms edit it. */
export const DEFAULT_CATEGORIES: Seed[] = [
  ["product_sales", "Product sales", "income", "in", "Product Revenue", ["sales", "product sales", "merchandise sales", "revenue", "sales income"]],
  ["service_revenue", "Service revenue", "income", "in", "Service Revenue", ["services", "service income", "consulting income", "fees earned", "service revenue", "professional fees income"]],
  ["shipping_income", "Shipping & other operating income", "income", "in", "Shipping / Other Operating Revenue", ["shipping income", "freight income", "delivery income", "shipping and handling income"]],
  ["refunds_given", "Refunds & discounts given", "income", "out", "Discounts & Returns", ["refunds", "returns", "discounts", "sales returns", "returns and allowances", "discounts given"]],
  ["materials", "Materials & inventory", "cogs", "out", "Product / Material Costs", ["cost of goods sold", "cogs", "materials", "supplies and materials", "inventory purchases", "purchases", "cost of sales", "job materials"]],
  ["subcontractors", "Subcontractors & direct labor", "cogs", "out", "Direct Labor", ["subcontractors", "direct labor", "cost of labor", "job labor"]],
  ["freight", "Freight, shipping & postage", "cogs", "out", "Freight / Shipping", ["freight", "shipping", "postage", "delivery", "shipping and delivery", "freight in", "postage and delivery", "shipping expense"]],
  ["merchant_fees", "Merchant & platform fees", "cogs", "out", "Merchant / Transaction Costs", ["merchant fees", "credit card fees", "processing fees", "merchant account fees", "transaction fees", "marketplace fees", "payment processing fees"]],
  ["wages", "Payroll: wages", "expense", "out", "Payroll & Benefits", ["salaries", "wages", "payroll", "salaries and wages", "payroll expenses", "officer salaries", "payroll wages"]],
  ["payroll_taxes", "Payroll taxes", "expense", "out", "Payroll & Benefits", ["payroll taxes", "employer taxes", "payroll tax expense"]],
  ["benefits", "Employee benefits", "expense", "out", "Payroll & Benefits", ["employee benefits", "health insurance", "benefits", "employee benefit programs"]],
  ["retirement", "Retirement contributions", "expense", "out", "Payroll & Benefits", ["401k", "retirement", "pension", "retirement plan", "401k match"]],
  ["contractors", "Contractors & outside services", "expense", "out", "Professional Fees", ["contractors", "outside services", "contract labor", "freelancers", "independent contractors"]],
  ["accounting_fees", "Accounting & tax fees", "expense", "out", "Professional Fees", ["accounting", "bookkeeping", "tax preparation", "accounting fees", "accounting and bookkeeping"]],
  ["legal_fees", "Legal fees", "expense", "out", "Professional Fees", ["legal", "legal fees", "attorney fees", "legal and professional fees"]],
  ["advertising", "Advertising & marketing", "expense", "out", "Sales & Marketing", ["advertising", "marketing", "advertising and marketing", "promotion", "advertising and promotion"]],
  ["commissions", "Commissions", "expense", "out", "Sales & Marketing", ["commissions", "commission expense", "sales commissions"]],
  ["rent", "Rent & lease", "expense", "out", "Occupancy", ["rent", "rent and lease", "rent expense", "lease", "rent or lease of buildings"]],
  ["utilities", "Utilities", "expense", "out", "Occupancy", ["utilities", "electricity", "gas and electric", "water", "utility expense"]],
  ["repairs", "Repairs & maintenance", "expense", "out", "Occupancy", ["repairs", "maintenance", "repairs and maintenance", "repair and maintenance"]],
  ["software", "Software & subscriptions", "expense", "out", "Technology & Software", ["software", "subscriptions", "dues and subscriptions", "computer software", "software and subscriptions", "saas"]],
  ["phone_internet", "Phone & internet", "expense", "out", "Technology & Software", ["telephone", "phone", "internet", "telephone expense", "communications", "phone and internet", "telephone and internet"]],
  ["computer", "Computer & small equipment", "expense", "out", "Technology & Software", ["computer", "computer equipment", "equipment expense", "small equipment", "computer and internet expenses"]],
  ["insurance", "Business insurance", "expense", "out", "Insurance", ["insurance", "liability insurance", "insurance expense", "business insurance", "general liability insurance"]],
  ["travel", "Travel", "expense", "out", "Travel & Entertainment", ["travel", "airfare", "lodging", "hotels", "travel expense", "travel expenses"]],
  ["meals", "Meals", "expense", "out", "Travel & Entertainment", ["meals", "meals and entertainment", "business meals", "entertainment", "meals and travel"]],
  ["vehicle", "Vehicle & fuel", "expense", "out", "Vehicle / Auto", ["auto", "vehicle", "fuel", "gas", "car and truck", "automobile", "automobile expense", "parking", "vehicle expenses", "auto expense"]],
  ["office_supplies", "Office supplies", "expense", "out", "Office & Administrative", ["office supplies", "supplies", "office expense", "office expenses", "stationery and printing", "office supplies and software"]],
  ["bank_fees", "Bank fees", "expense", "out", "Office & Administrative", ["bank charges", "bank fees", "service charges", "bank service charges", "bank charges and fees"]],
  ["licenses", "Licenses, permits & dues", "expense", "out", "Office & Administrative", ["licenses", "permits", "dues", "memberships", "taxes and licenses", "licenses and permits"]],
  ["training", "Training & education", "expense", "out", "Other Operating Expenses", ["training", "education", "continuing education", "training and education"]],
  ["interest_income", "Interest income", "other", "in", "Interest Income", ["interest income", "interest earned"]],
  ["other_income", "Other income", "other", "in", "Other Income", ["other income", "miscellaneous income", "misc income"]],
  ["interest_expense", "Interest expense", "other", "out", "Interest Expense", ["interest expense", "interest paid", "finance charges", "loan interest"]],
  ["charitable", "Charitable contributions", "other", "out", "Other Expense", ["charitable contributions", "donations", "contributions", "charitable donations"]],
  ["owner_draws", "Owner draws & distributions", "balance", "out", "Equity", ["owner draw", "owners draw", "distributions", "shareholder distributions", "member draws", "owner distributions", "draws"]],
  ["owner_contributions", "Owner contributions", "balance", "in", "Equity", ["owner contribution", "owners investment", "capital contribution", "shareholder contribution", "owner investment", "member contributions"]],
  ["sales_tax_paid", "Sales tax payments", "balance", "out", "Other Current Liabilities", ["sales tax payable", "sales tax", "sales tax liability"]],
  ["equipment", "Equipment purchases (capitalized)", "balance", "out", "Fixed Assets", ["equipment", "furniture and equipment", "machinery", "fixed assets", "machinery and equipment"]],
];
/** Starter firm rules for common US vendors (text found in the bank description → category key). Longest match wins. */
export const DEFAULT_FIRM_RULES: [contains: string, direction: Direction | null, category: string][] = [
  ["uber eats", "out", "meals"], ["doordash", "out", "meals"], ["grubhub", "out", "meals"], ["starbucks", "out", "meals"], ["chipotle", "out", "meals"], ["mcdonald", "out", "meals"], ["panera", "out", "meals"],
  ["uber", "out", "travel"], ["lyft", "out", "travel"], ["delta air", "out", "travel"], ["american airlines", "out", "travel"], ["united airlines", "out", "travel"], ["southwest", "out", "travel"],
  ["jetblue", "out", "travel"], ["alaska air", "out", "travel"], ["airbnb", "out", "travel"], ["marriott", "out", "travel"], ["hilton", "out", "travel"], ["hyatt", "out", "travel"], ["expedia", "out", "travel"],
  ["adobe", "out", "software"], ["microsoft", "out", "software"], ["google gsuite", "out", "software"], ["google workspace", "out", "software"], ["zoom", "out", "software"], ["slack", "out", "software"],
  ["dropbox", "out", "software"], ["intuit", "out", "software"], ["quickbooks", "out", "software"], ["atlassian", "out", "software"], ["github", "out", "software"], ["notion", "out", "software"],
  ["canva", "out", "software"], ["amazon web services", "out", "software"], ["aws", "out", "software"], ["godaddy", "out", "software"], ["squarespace", "out", "software"], ["docusign", "out", "software"],
  ["facebk", "out", "advertising"], ["facebook ads", "out", "advertising"], ["meta ads", "out", "advertising"], ["google ads", "out", "advertising"], ["linkedin", "out", "advertising"], ["yelp", "out", "advertising"],
  ["verizon", "out", "phone_internet"], ["at&t", "out", "phone_internet"], ["t-mobile", "out", "phone_internet"], ["comcast", "out", "phone_internet"], ["spectrum", "out", "phone_internet"], ["xfinity", "out", "phone_internet"],
  ["staples", "out", "office_supplies"], ["office depot", "out", "office_supplies"], ["officemax", "out", "office_supplies"],
  ["shell oil", "out", "vehicle"], ["exxon", "out", "vehicle"], ["chevron", "out", "vehicle"], ["speedway", "out", "vehicle"], ["parking", "out", "vehicle"],
  ["usps", "out", "freight"], ["fedex", "out", "freight"], ["ups store", "out", "freight"], ["stamps.com", "out", "freight"], ["shipstation", "out", "freight"], ["pirate ship", "out", "freight"],
  ["gusto", "out", "wages"], ["adp", "out", "wages"], ["paychex", "out", "wages"], ["eftps", "out", "payroll_taxes"], ["irs usataxpymt", "out", "payroll_taxes"],
  ["state farm", "out", "insurance"], ["geico", "out", "insurance"], ["progressive", "out", "insurance"], ["the hartford", "out", "insurance"], ["next insurance", "out", "insurance"],
  ["monthly service fee", "out", "bank_fees"], ["service charge", "out", "bank_fees"], ["overdraft", "out", "bank_fees"], ["wire fee", "out", "bank_fees"],
  ["interest charge", "out", "interest_expense"], ["interest paid", "in", "interest_income"], ["interest earned", "in", "interest_income"],
];

// ---- matching account names ----
const words = (s: string) => s.toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter(w => w.length > 1 && !["and", "the", "of", "or", "expense", "expenses"].includes(w));
const norm = (s: string) => words(s).join(" ");
const FITS: Record<string, (a: Account) => boolean> = {
  income: a => a.type === "Income" || a.type === "Other Income", cogs: a => a.type === "Cost of Goods Sold" || a.type === "Expense",
  expense: a => a.type === "Expense" || a.type === "Other Expense", other: a => ["Other Income", "Other Expense", "Income", "Expense"].includes(a.type),
  balance: a => ["Equity", "Long Term Liability", "Other Current Liability", "Fixed Asset", "Other Asset", "Other Current Asset"].includes(a.type),
};
const fits = (c: Category, a: Account) => {
  if (c.key === "refunds_given") return a.type === "Income";
  if (c.kind === "other") return c.direction === "in" ? a.type === "Other Income" || a.type === "Income" : a.type === "Other Expense" || a.type === "Expense";
  if (c.key === "owner_draws" || c.key === "owner_contributions") return a.type === "Equity";
  if (c.key === "sales_tax_paid") return a.type === "Other Current Liability";
  if (c.key === "equipment") return a.type === "Fixed Asset";
  return FITS[c.kind]!(a);
};
export function nameScore(c: Category, a: Account): number {
  const an = norm(a.name);
  if (!an) return 0;
  const terms = [c.name, ...c.synonyms].map(norm).filter(Boolean);
  if (terms.includes(an)) return 1;
  // The account's name contains a whole synonym ("Travel expenses" ⊇ "travel"); a short account name inside a longer synonym
  // ("Sales" ⊂ "sales returns") is not enough on its own.
  if (terms.some(t => t.length >= 4 && ` ${an} `.includes(` ${t} `))) return 0.8;
  const aw = new Set(words(a.name));
  let best = 0;
  for (const t of terms) { const tw = words(t); const inter = tw.filter(w => aw.has(w)).length; best = Math.max(best, inter / new Set([...tw, ...aw]).size); }
  return Math.round(best * 0.7 * 100) / 100;
}

/**
 * Proposes the client account for each category: how the client actually coded the firm's known vendors in the last year
 * (strongest), then account names. Unmapped categories are left for AI or the person.
 */
export function suggestMapping(categories: Category[], accounts: Account[], history: HistoryModel | null, firmRules: FirmRule[], uncategorized: Set<string>): Map<string, MapEntry> {
  const usable = accounts.filter(a => a.active && !uncategorized.has(a.id) && !isBankish(a) && a.type !== "Accounts Receivable" && a.type !== "Accounts Payable");
  const out = new Map<string, MapEntry>();
  for (const c of categories.filter(x => x.active)) {
    const cands = usable.filter(a => fits(c, a));
    // Evidence: past lines matching this category's firm rules, and which account they went to.
    const ev = new Map<string, number>();
    for (const r of firmRules.filter(x => x.categoryId === c.id)) {
      const needle = normalizeDesc(r.contains) || r.contains.toUpperCase();
      for (const bucket of [history?.byDesc ?? {}]) for (const [k, counts] of Object.entries(bucket)) {
        const [dir, desc] = [k.slice(0, k.indexOf("|")), k.slice(k.indexOf("|") + 1)];
        if (r.direction && dir !== r.direction) continue;
        if (!desc || !` ${desc} `.includes(` ${needle} `)) continue;
        for (const [acc, n] of Object.entries(counts)) if (cands.some(a => a.id === acc)) ev.set(acc, (ev.get(acc) ?? 0) + n);
      }
    }
    const evTotal = [...ev.values()].reduce((a, b) => a + b, 0);
    const scored = cands.map(a => {
      const ns = nameScore(c, a), n = ev.get(a.id) ?? 0, share = evTotal ? n / evTotal : 0;
      const hs = n >= 2 ? 0.6 + 0.35 * share : 0;
      return { a, ns, hs, n, score: Math.max(ns, hs) + (ns >= 0.5 && hs > 0 ? 0.05 : 0) };
    }).sort((x, y) => y.score - x.score || x.a.fullName.localeCompare(y.a.fullName));
    const best = scored[0];
    if (!best || best.score < 0.5) continue;
    const viaHistory = best.hs >= best.ns;
    out.set(c.id, { categoryId: c.id, accountId: best.a.id, source: viaHistory ? "history" : "name", confirmed: false, confidence: Math.min(1, Math.round(best.score * 100) / 100),
      reason: viaHistory ? `${best.n} past lines from this category's vendors went to ${best.a.name}` : `Account name "${best.a.name}" matches "${c.name}"` });
  }
  return out;
}

/** Firm rule → this client's account through the mapping. */
export function fromFirmRules(it: BankItem, rules: FirmRule[], categories: Map<string, Category>, mapping: Map<string, MapEntry>): Suggestion | null {
  const hay = ` ${`${it.description} ${it.payeeName ?? ""}`.toLowerCase().replace(/[^a-z0-9&.\- ]+/g, " ").replace(/\s+/g, " ")} `;
  const hits = rules.filter(r => (!r.direction || r.direction === it.direction) && r.contains && hay.includes(r.contains.toLowerCase())).sort((a, b) => b.contains.length - a.contains.length);
  for (const r of hits) {
    const c = categories.get(r.categoryId), m = mapping.get(r.categoryId);
    if (!c || !c.active || !m?.accountId) continue;
    return { kind: "categorize", accountId: m.accountId, confidence: m.confirmed ? 0.85 : 0.7, source: "firm",
      reason: `Firm rule "${r.contains}" → ${c.name}${m.confirmed ? "" : " (mapping not confirmed yet)"}` };
  }
  return null;
}

/** Full suggestion order: client rules, transfers and matches (in suggestAll), firm rules vs. history (the more confident wins), AI later. */
export function suggestWithFirm(items: BankItem[], ctx: Parameters<typeof suggestAll>[1] & { firmRules: FirmRule[]; categories: Category[]; mapping: Map<string, MapEntry> }) {
  const base = suggestAll(items, { ...ctx, history: null });
  const cats = new Map(ctx.categories.map(c => [c.id, c]));
  const accMap = new Map(ctx.accounts.map(a => [a.id, a]));
  for (const it of items) {
    if (base.has(it.key)) continue;
    const firm = fromFirmRules(it, ctx.firmRules, cats, ctx.mapping);
    const hist = ctx.history ? fromHistory(it, ctx.history, accMap) : null;
    const pick = firm && hist ? (hist.confidence >= 0.9 && hist.confidence > firm.confidence ? hist : firm) : firm ?? hist;
    if (pick) base.set(it.key, pick);
  }
  return base;
}

// ---- accuracy test ----
export type Accuracy = {
  ranAt: string; from: string; to: string; lines: number; suggested: number; correct: number; confident: number; confidentCorrect: number;
  bySource: Record<string, { suggested: number; correct: number }>;
  byAccount: { accountId: string; name: string; lines: number; correct: number }[];
  misses: { date: string; description: string; amount: number; actual: string; suggested: string; source: string }[];
};
/**
 * Replays the last `testDays` of lines the client already categorized: suggestions are built only from what was known before
 * (history from earlier lines, rules, firm rules) and compared with how each line was actually booked. No AI is used.
 */
export function accuracyTest(purchases: Record<string, unknown>[], deposits: Record<string, unknown>[], accounts: Account[], uncategorized: Set<string>, testFrom: string, testTo: string,
  ctx: { rules: Rule[]; firmRules: FirmRule[]; categories: Category[]; mapping: Map<string, MapEntry>; learn: (p: Record<string, unknown>[], d: Record<string, unknown>[]) => HistoryModel }): Accuracy {
  const byId = new Map(accounts.map(a => [a.id, a]));
  const pl = (id: string) => { const a = byId.get(id); return !!a && !uncategorized.has(id) && ["Income", "Other Income", "Expense", "Other Expense", "Cost of Goods Sold"].includes(a.type); };
  const before = (t: Record<string, unknown>) => String(t.TxnDate ?? "") < testFrom;
  const history = ctx.learn(purchases.filter(before), deposits.filter(before));
  const test = [...itemsFromWhere("Purchase", purchases, accounts, pl), ...itemsFromWhere("Deposit", deposits, accounts, pl)].filter(i => i.date >= testFrom && i.date <= testTo);
  const sugg = suggestWithFirm(test, { accounts, rules: ctx.rules, history, clearingId: null, feedAccounts: new Set(), invoices: [], bills: [], firmRules: ctx.firmRules, categories: ctx.categories, mapping: ctx.mapping });
  const r: Accuracy = { ranAt: new Date().toISOString(), from: testFrom, to: testTo, lines: test.length, suggested: 0, correct: 0, confident: 0, confidentCorrect: 0, bySource: {}, byAccount: [], misses: [] };
  const acc = new Map<string, { lines: number; correct: number }>();
  for (const it of test) {
    const actual = it.uncategorizedAccountId, s = sugg.get(it.key);
    const a = acc.get(actual) ?? { lines: 0, correct: 0 }; a.lines++; acc.set(actual, a);
    if (!s || !(s.kind === "categorize" || s.kind === "transfer")) continue;
    const ok = s.accountId === actual;
    r.suggested++; if (ok) { r.correct++; a.correct++; }
    if (s.confidence >= 0.8) { r.confident++; if (ok) r.confidentCorrect++; }
    const b = (r.bySource[s.source] ??= { suggested: 0, correct: 0 }); b.suggested++; if (ok) b.correct++;
    if (!ok && r.misses.length < 200) r.misses.push({ date: it.date, description: it.description.slice(0, 120), amount: it.amount, actual: byId.get(actual)?.name ?? actual, suggested: byId.get(s.accountId)?.name ?? s.accountId, source: s.source });
  }
  r.byAccount = [...acc.entries()].map(([id, v]) => ({ accountId: id, name: byId.get(id)?.fullName ?? id, ...v })).sort((x, y) => y.lines - x.lines).slice(0, 25);
  // Show the most common kinds of miss first.
  const freq = new Map<string, number>(); for (const m of r.misses) freq.set(`${m.actual}|${m.suggested}`, (freq.get(`${m.actual}|${m.suggested}`) ?? 0) + 1);
  r.misses.sort((x, y) => (freq.get(`${y.actual}|${y.suggested}`)! - freq.get(`${x.actual}|${x.suggested}`)!) || y.amount - x.amount);
  r.misses = r.misses.slice(0, 25);
  return r;
}
export { fromRules };
