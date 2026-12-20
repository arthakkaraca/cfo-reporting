// Builds a PDF from sample data and checks it is a valid, multi-page document with the expected text.
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import { accountDrill, compareBenchmarks, expenseSpikes, health, monthlyMetrics, partyDrill, ttmTotals, type AnalyticsSnapshot } from "./engine";
import { draftNarrative, pnlSummary } from "./narrative";
import { buildAnalyticsPdf, pdfFilename } from "./pdf";
const months = Array.from({ length: 24 }, (_, i) => new Date(Date.UTC(2024, 11 + i, 1)).toISOString().slice(0, 7));
const s: AnalyticsSnapshot = { version: 1, refreshedAt: "", currency: "USD", basis: "Accrual", fyStartMonth: 1, lastClosedMonth: "2026-11", months,
  accounts: [{ id: "1", name: "Sales — wholesale ★", category: "Income", values: months.map((_, i) => 1000 + i * 10) }, { id: "2", name: "Rent", category: "Expenses", values: months.map(() => 300) }],
  bs: months.map(month => ({ month, cash: 5000, ar: 900, inventory: null, currentAssets: 6000, currentLiabilities: 2000, ap: 300, totalAssets: 8000, totalLiabilities: 2000, equity: 6000 })),
  customers: null, products: null, vendors: null, arAging: null };
const data: any = { currency: "USD", basis: "Accrual", lastClosedMonth: "2026-11", months, metrics: monthlyMetrics(s), ttm: ttmTotals(s), priorTtm: ttmTotals(s, 11), health: health(s, compareBenchmarks(s, null)),
  revenueAccounts: accountDrill(s, ["Income"]), expenseAccounts: accountDrill(s, ["COGS", "Expenses"]), customers: null, products: null, vendors: null,
  spikes: expenseSpikes(s), arAging: null, benchmarks: [], pnl: pnlSummary(s), narrative: draftNarrative(s) };
void partyDrill;
(async () => {
  const bytes = await buildAnalyticsPdf({ firmName: "Firm ≥ Co", companyName: "Client “A”", data, logo: null, summary: "Line one.\nLine two → with arrow.", alertIndexes: [], narrative: data.narrative, preparedOn: new Date() });
  assert.equal(Buffer.from(bytes.slice(0, 5)).toString(), "%PDF-");
  const doc = await PDFDocument.load(bytes);
  assert.ok(doc.getPageCount() >= 3 && doc.getPageCount() <= 8, `pages ${doc.getPageCount()}`);
  assert.equal(doc.getTitle(), "Client “A” - Executive analytics - November 2026");
  assert.equal(pdfFilename("Brava / Foods: LLC", "2026-11"), "Brava  Foods LLC - Executive analytics 2026-11.pdf".replace("  ", " "));
  console.log(`PASS analytics pdf (${doc.getPageCount()} pages, ${bytes.length} bytes)`);
})().catch(e => { console.error(e); process.exit(1); });
