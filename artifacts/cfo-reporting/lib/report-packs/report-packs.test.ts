// Development regression for the report-pack parser, KPIs and sheet layout.
// Fixtures follow the QuickBooks Online Reports API JSON layout. No I/O.
import assert from "node:assert/strict";
import { columnFor, flattenReport, groupTotal, totalColumn } from "./qbo-table";
import { agingOver60, agingTotal, computeKpis } from "./kpis";
import { buildTabs, type PackData } from "./layout";

const col = (title: string, start?: string, end?: string) => ({ ColTitle: title, ColType: "Money", ...(start ? { MetaData: [{ Name: "StartDate", Value: start }, { Name: "EndDate", Value: end }] } : {}) });
const data = (label: string, id: string | null, ...values: string[]) => ({ type: "Data", ColData: [{ value: label, ...(id ? { id } : {}) }, ...values.map(value => ({ value }))] });
const section = (group: string, label: string, rows: unknown[], ...totals: string[]) => ({
  type: "Section", group, Header: { ColData: [{ value: label }, ...totals.map(() => ({ value: "" }))] },
  Rows: { Row: rows }, Summary: { ColData: [{ value: `Total ${label}` }, ...totals.map(value => ({ value }))] },
});

const balanceSheet = {
  Header: { ReportName: "BalanceSheet", ReportBasis: "Accrual", Currency: "USD", StartPeriod: "2026-10-01", EndPeriod: "2026-11-30", Time: "2026-12-19T10:00:00-08:00" },
  Columns: { Column: [{ ColTitle: "", ColType: "Account" }, col("Oct 2026", "2026-10-01", "2026-10-31"), col("Nov 2026", "2026-11-01", "2026-11-30")] },
  Rows: { Row: [
    section("TotalAssets", "ASSETS", [
      section("CurrentAssets", "Current Assets", [
        section("BankAccounts", "Bank Accounts", [data("Checking", "35", "120000.00", "100000.00")], "120000.00", "100000.00"),
        section("AR", "Accounts Receivable", [data("Accounts Receivable (A/R)", "84", "40000.00", "50000.00")], "40000.00", "50000.00"),
      ], "160000.00", "150000.00"),
    ], "160000.00", "150000.00"),
    section("TotalLiabilitiesAndEquity", "LIABILITIES AND EQUITY", [
      section("Liabilities", "Liabilities", [
        section("CurrentLiabilities", "Current Liabilities", [
          section("AP", "Accounts Payable", [data("Accounts Payable (A/P)", "33", "20000.00", "30000.00")], "20000.00", "30000.00"),
        ], "20000.00", "30000.00"),
      ], "20000.00", "30000.00"),
      section("Equity", "Equity", [data("Retained Earnings", "2", "140000.00", "120000.00")], "140000.00", "120000.00"),
    ], "160000.00", "150000.00"),
  ] },
};
const pl = (income: string, cogs: string, expenses: string) => {
  const gp = (Number(income) - Number(cogs)).toFixed(2), noi = (Number(gp) - Number(expenses)).toFixed(2);
  return {
    Header: { ReportName: "ProfitAndLoss", ReportBasis: "Accrual", Currency: "USD", StartPeriod: "2026-11-01", EndPeriod: "2026-11-30", SummarizeColumnsBy: "Total", Time: "2026-12-19T10:00:00-08:00" },
    Columns: { Column: [{ ColTitle: "", ColType: "Account" }, { ColTitle: "Total", ColType: "Money" }] },
    Rows: { Row: [
      section("Income", "Income", [data("Sales", "1", income)], income),
      section("COGS", "Cost of Goods Sold", [data("Cost of Goods Sold", "80", cogs)], cogs),
      { type: "Section", group: "GrossProfit", Summary: { ColData: [{ value: "Gross Profit" }, { value: gp }] } },
      section("Expenses", "Expenses", [data("Rent", "7", expenses)], expenses),
      { type: "Section", group: "NetOperatingIncome", Summary: { ColData: [{ value: "Net Operating Income" }, { value: noi }] } },
      { type: "Section", group: "NetIncome", Summary: { ColData: [{ value: "Net Income" }, { value: noi }] } },
    ] },
  };
};
const aging = (name: string) => ({
  Header: { ReportName: name, Currency: "USD", Time: "2026-12-19T10:00:00-08:00" },
  Columns: { Column: [{ ColTitle: "", ColType: "Customer" }, ...["Current", "1 - 30", "31 - 60", "61 - 90", "91 and over", "Total"].map(t => ({ ColTitle: t, ColType: "Money" }))] },
  Rows: { Row: [
    data("Acme Co", "5", "10000.00", "5000.00", "", "2000.00", "3000.00", "20000.00"),
    data("Beta LLC", "6", "30000.00", "", "", "", "", "30000.00"),
    { type: "Section", group: "GrandTotal", Summary: { ColData: [{ value: "TOTAL" }, { value: "40000.00" }, { value: "5000.00" }, { value: "" }, { value: "2000.00" }, { value: "3000.00" }, { value: "50000.00" }] } },
  ] },
});

// --- flattenReport ---
const bs = flattenReport(balanceSheet, "BalanceSheet");
assert.equal(bs.columns.length, 2);
assert.equal(columnFor(bs, "2026-11-30"), 1);
assert.equal(groupTotal(bs, "BankAccounts", 1), 100000);
assert.equal(groupTotal(bs, "CurrentLiabilities", 1), 30000);
assert.equal(groupTotal(bs, "TotalAssets", 0), 160000);
assert.equal(bs.rows.filter(r => r.kind === "data").length, 4);
assert.throws(() => flattenReport(balanceSheet, "ProfitAndLoss"));
const ar = flattenReport(aging("AgedReceivables"), "AgedReceivables");
assert.equal(totalColumn(ar), 5);
assert.equal(agingTotal(ar), 50000);
assert.equal(agingOver60(ar), 0.1); // (2000 + 3000) / 50000
assert.equal(ar.rows[0]!.values[2], null); // blank cell stays blank, not zero

// --- KPIs ---
const totals = (t: ReturnType<typeof flattenReport>) => {
  const out: Record<string, string> = {};
  for (const g of ["Income", "COGS", "GrossProfit", "Expenses", "NetOperatingIncome", "NetIncome"]) { const v = groupTotal(t, g, 0); if (v !== null) out[g] = String(v); }
  return out;
};
const cur = totals(flattenReport(pl("100000.00", "40000.00", "50000.00"), "ProfitAndLoss"));
const kpis = computeKpis({
  monthEnd: "2026-11-30", priorMonthEnd: "2026-10-31",
  current: cur, priorMonth: totals(flattenReport(pl("80000.00", "30000.00", "45000.00"), "ProfitAndLoss")),
  priorYear: totals(flattenReport(pl("50000.00", "20000.00", "25000.00"), "ProfitAndLoss")),
  ytd: totals(flattenReport(pl("900000.00", "360000.00", "450000.00"), "ProfitAndLoss")),
  balanceSheet: bs, ar, ap: flattenReport(aging("AgedPayables"), "AgedPayables"), ebitda: { current: 12000, ytd: 95000 },
});
const k = (name: string) => kpis.find(x => x.name === name)?.value;
assert.equal(k("Revenue (month)"), 100000);
assert.equal(k("Revenue growth vs prior month"), 0.25);
assert.equal(k("Revenue growth vs same month last year"), 1);
assert.equal(k("Gross margin (month)"), 0.6);
assert.equal(k("Net income (month)"), 10000);
assert.equal(k("EBITDA margin (month)"), 0.12);
assert.equal(k("Cash (bank balances)"), 100000);
assert.equal(k("Change in cash (month)"), -20000);
assert.equal(k("Cash runway at this month's burn"), 5);
assert.equal(k("Working capital"), 120000);
assert.equal(k("Current ratio"), 5);
assert.equal(k("DSO (days sales outstanding)"), 15); // 50000 / 100000 * 30
assert.equal(k("DPO (days payables outstanding)"), 50000 / 90000 * 30);

// --- layout ---
const pack: PackData = {
  companyName: "Brava", month: "2026-11", monthLabel: "November 2026", basis: "Accrual", currency: "USD", generatedAt: "2026-12-19 16:00 UTC",
  fiscalYearLabel: "Starts in January", kpis, management: { templateName: "Management P&L", sections: [{ name: "Revenue", rows: [
    { id: "a", name: "Product sales", kind: "DETAIL", values: { current: "100000", priorMonth: "80000", priorYear: "50000", ytd: "900000" } },
    { id: "b", name: "Gross Profit %", kind: "CALCULATED", percentage: true, values: { current: "60.00", priorMonth: "62.50", priorYear: null, ytd: "60.00" } },
  ] }] },
  plByMonth: flattenReport(pl("100000.00", "40000.00", "50000.00"), "ProfitAndLoss"), balanceSheet: bs,
  cashFlow: flattenReport({ Header: { ReportName: "CashFlow", Option: [{ Name: "NoReportData", Value: "true" }] }, Columns: { Column: [{ ColTitle: "", ColType: "Account" }, { ColTitle: "Total", ColType: "Money" }] }, Rows: {} }, "CashFlow"),
  ar, ap: flattenReport(aging("AgedPayables"), "AgedPayables"),
  reconciliation: [{ period: "November 2026", qboNetIncome: "10000", mappedNetIncome: "10000", unmappedNetIncome: "0", reconciled: true }],
  unmappedAccounts: [], warnings: ["Example warning"],
};
const tabs = buildTabs(pack, { ytdPeriod: "Jan 1 – Nov 30, 2026", bsPeriod: "As of Nov 30", asOf: "As of Nov 30", bsChange: { from: 0, to: 1 } });
assert.deepEqual(tabs.map(t => t.title), ["Summary", "Management P&L", "P&L by Month", "Balance Sheet", "Cash Flow", "AR Aging", "AP Aging", "Notes"]);
const bsTab = tabs.find(t => t.title === "Balance Sheet")!;
const checking = bsTab.rows.find(r => String(r.cells[0]?.v).trim() === "Checking")!;
assert.equal(checking.cells[3]!.v, -20000); // change column = Nov - Oct
const mgmt = tabs.find(t => t.title === "Management P&L")!;
const gpPct = mgmt.rows.find(r => r.cells[0]?.v === "Gross Profit %")!;
assert.equal(gpPct.cells[1]!.v, 0.6); assert.equal(gpPct.cells[1]!.f, "percent");
assert.equal(gpPct.cells[3]!.v, 0.6 - 0.625); // change vs prior month
assert.equal(gpPct.cells[4]!.v, null);       // missing prior-year value stays blank
assert.ok(tabs.find(t => t.title === "Cash Flow")!.rows.some(r => r.cells[0]?.v === "No activity for this period."));
assert.ok(tabs[0]!.rows.some(r => String(r.cells[0]?.v).includes("Example warning")));
for (const tab of tabs) for (const row of tab.rows) for (const c of row.cells) assert.ok(c.v === null || typeof c.v === "string" || Number.isFinite(c.v), `${tab.title}: bad cell`);
console.log(`PASS report-packs: ${kpis.length} KPIs, ${tabs.length} tabs`);
