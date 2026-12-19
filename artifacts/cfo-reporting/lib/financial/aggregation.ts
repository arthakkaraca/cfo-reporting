import { accountStatementType } from "../accounting/statement-types";
import { decimal, percent, sum, units } from "./decimal";
import { contribution } from "./qbo-reports";
import { periodKeys, type ActualRow, type FinancialSnapshot, type FinancialView, type ManagementRow, type PeriodKey, type Values } from "./types";

export type LocalAccount = {
  id: string; qboAccountId: string; name: string; fullyQualifiedName: string | null;
  accountType: string; accountSubType: string | null; classification: string | null; active: boolean; sourcePresent: boolean;
};
export type Hierarchy = {
  name: string;
  sections: { id: string; name: string; position: number }[];
  lines: { id: string; sectionId: string; name: string; kind: "DETAIL" | "SUBTOTAL" | "CALCULATED"; calculationKey: string | null; position: number; parentLineId: string | null }[];
  mappings: { accountId: string; reportLineId: string }[];
};
const values = (): Values => ({ current: "0", priorMonth: "0", priorYear: "0", ytd: "0" });
const key = (name: string) => name.toLowerCase().replace(/[^a-z]/g, "");
const calculatedNames = new Set(["totalrevenue","totalcostofgoodssold","grossprofit","grossprofitpercentage","grossprofitpercent","totaloperatingexpenses","operatingincome","ebitda","ebitdapercentage","ebitdapercent","totalotherincomeexpense","otherincomeexpense","netincome"]);

export function aggregateFinancials(snapshot: FinancialSnapshot, local: LocalAccount[], hierarchy: Hierarchy | null) {
  const rows = new Map<string, ActualRow>(), accountLookup = new Map(local.map(a => [a.qboAccountId, a]));
  const lineLookup = new Map(hierarchy?.lines.map(l => [l.id, l]) ?? []);
  const sectionLookup = new Map(hierarchy?.sections.map(s => [s.id, s]) ?? []);
  const mappings = new Map(hierarchy?.mappings.map(m => [m.accountId, m.reportLineId]) ?? []);
  const ensure = (qboId: string, sourceName: string): ActualRow => {
    const found = rows.get(qboId);
    if (found) return found;
    const account = accountLookup.get(qboId);
    const mappedLine = account ? lineLookup.get(mappings.get(account.id) ?? "") : undefined;
    const eligible = account ? accountStatementType(account) === "PROFIT_AND_LOSS" : false;
    const validMapping = eligible && mappedLine?.kind === "DETAIL";
    const row: ActualRow = {
      qboAccountId: qboId, accountId: account?.id ?? null, name: account?.fullyQualifiedName ?? account?.name ?? sourceName,
      accountType: account?.accountType ?? "Not synchronized", accountSubType: account?.accountSubType ?? null,
      active: account?.active ?? false, sourcePresent: account?.sourcePresent ?? false, values: values(), categories: {},
      reportLineId: validMapping ? mappedLine!.id : null,
      mapping: validMapping ? `${sectionLookup.get(mappedLine!.sectionId)?.name ?? "Section"} / ${mappedLine!.name}` : null,
      issue: !account ? "QBO account ID not found in this Company's synchronized accounts. Sync the Chart of Accounts; no name matching was used." :
        !eligible ? "Synchronized account type is not eligible for P&L. Source activity is retained as unclassified." :
        mappedLine && !validMapping ? "Existing mapping is not a DETAIL line; excluded from management presentation only." :
        !validMapping ? "Unmapped" : null,
    };
    rows.set(qboId, row);
    return row;
  };
  for (const a of local) if (accountStatementType(a) === "PROFIT_AND_LOSS") ensure(a.qboAccountId, a.name);
  for (const p of periodKeys) for (const source of snapshot.reports[p].accounts) {
    const row = ensure(source.qboAccountId, source.name);
    row.values[p] = source.amount;
    row.categories[p] = source.category;
  }
  const accounts = [...rows.values()].sort((a, b) => a.name.localeCompare(b.name) || a.qboAccountId.localeCompare(b.qboAccountId));
  const unmapped = {} as FinancialView["unmapped"];
  const reconciliation = {} as NonNullable<FinancialView["reconciliation"]>;
  const calculations = {} as Record<PeriodKey, Record<string, string | null>>;
  for (const p of periodKeys) {
    let sourceTotal = 0n, mappedTotal = 0n, absent = 0n, absolute = 0n, count = 0;
    const grouped: Record<string, bigint> = { Income: 0n, COGS: 0n, Expenses: 0n, OtherIncome: 0n, OtherExpenses: 0n };
    let da = 0n;
    for (const a of accounts) {
      const category = a.categories[p];
      if (!category) continue;
      const amount = units(a.values[p]), net = contribution(category, a.values[p]);
      sourceTotal += net;
      if (a.reportLineId) {
        mappedTotal += net;
        grouped[category] = (grouped[category] ?? 0n) + amount;
        const line = lineLookup.get(a.reportLineId);
        if (category === "Expenses" && (["depreciation","amortization"].includes(key(a.accountSubType ?? "")) ||
          key(line?.name ?? "") === "depreciationamortization")) da += amount;
      } else {
        absent += net;
        if (amount !== 0n) count++;
        absolute += amount < 0n ? -amount : amount;
      }
    }
    const revenue = grouped.Income!, cogs = grouped.COGS!, expenses = grouped.Expenses!, other = grouped.OtherIncome! - grouped.OtherExpenses!;
    const gross = revenue - cogs, operating = gross - expenses, ebitda = operating + da;
    calculations[p] = {
      totalrevenue: decimal(revenue), totalcostofgoodssold: decimal(cogs), grossprofit: decimal(gross),
      grossprofitpercentage: percent(decimal(gross), decimal(revenue)), grossprofitpercent: percent(decimal(gross), decimal(revenue)),
      totaloperatingexpenses: decimal(expenses), operatingincome: decimal(operating), ebitda: decimal(ebitda),
      ebitdapercentage: percent(decimal(ebitda), decimal(revenue)), ebitdapercent: percent(decimal(ebitda), decimal(revenue)),
      totalotherincomeexpense: decimal(other), otherincomeexpense: decimal(other), netincome: decimal(mappedTotal),
    };
    const report = snapshot.reports[p];
    const difference = report.netIncome === null ? null : sourceTotal - units(report.netIncome);
    unmapped[p] = { count, netAmount: decimal(absent), absoluteAmount: decimal(absolute) };
    reconciliation[p] = {
      qboNetIncome: report.netIncome, sourceNetIncome: decimal(sourceTotal),
      difference: difference === null ? null : decimal(difference), reconciled: difference === 0n, noReportData: report.noReportData,
      mappedNetIncome: decimal(mappedTotal), unmappedNetIncome: decimal(absent), sourceTotals: snapshot.reports[p].totals,
    };
  }
  const sections = (hierarchy?.sections ?? []).slice().sort((a,b) => a.position-b.position).map(section => {
    const lines = hierarchy!.lines.filter(l => l.sectionId === section.id).sort((a,b) => a.position-b.position);
    const detailValues = (lineId: string, p: PeriodKey) => sum(accounts.filter(a => a.reportLineId === lineId).map(a => a.values[p]));
    const sectionRows: ManagementRow[] = lines.map(line => {
      let nameKey = key(line.calculationKey ?? line.name);
      if (line.name.includes("%") && ["grossprofit","ebitda"].includes(nameKey)) nameKey += "percentage";
      const entries = periodKeys.map(p => [p, line.kind === "DETAIL" ? detailValues(line.id, p) :
        calculatedNames.has(nameKey) ? calculations[p][nameKey] ?? null :
        line.kind === "SUBTOTAL" ? sum(lines.filter(l => l.kind === "DETAIL").map(l => detailValues(l.id,p))) : null]);
      return { id: line.id, name: line.name, kind: line.kind, values: Object.fromEntries(entries) as ManagementRow["values"],
        percentage: ["grossprofitpercentage","grossprofitpercent","ebitdapercentage","ebitdapercent"].includes(nameKey) };
    });
    for (const [anchor, label, calculation] of [["grossprofit","Gross Profit %","grossprofitpercentage"],["ebitda","EBITDA %","ebitdapercentage"]]) {
      if (lines.some(l => key(l.calculationKey ?? l.name) === anchor) && !sectionRows.some(r => r.percentage && key(r.name).startsWith(anchor!))) {
        sectionRows.push({ id: `derived-${section.id}-${calculation}`, name: label!, kind: "CALCULATED", percentage: true,
          values: Object.fromEntries(periodKeys.map(p => [p, calculations[p][calculation!] ?? null])) as ManagementRow["values"] });
      }
    }
    return { id: section.id, name: section.name, rows: sectionRows };
  });
  return { accounts, sections, unmapped, reconciliation };
}