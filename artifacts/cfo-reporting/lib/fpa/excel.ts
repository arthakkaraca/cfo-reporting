import "server-only";
import ExcelJS from "exceljs";
import { CATEGORIES, CATEGORY_LABEL, monthLabel, type BudgetLine, type Category } from "./engine";

// Budget template: one row per account, one column per fiscal month. Account ID ties a row to
// its QuickBooks account; rows without an ID become budget-only lines (matched by name next time).
const HEADER = ["Account ID", "Account", "Category"];
const fromLabel = new Map<string, Category>([
  ...CATEGORIES.map(c => [CATEGORY_LABEL[c].toLowerCase(), c] as const),
  ...CATEGORIES.map(c => [c.toLowerCase(), c] as const),
  ["revenue", "Income"], ["income", "Income"], ["cogs", "COGS"], ["expenses", "Expenses"], ["expense", "Expenses"],
]);
const longMonth = (m: string) => `${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;

export async function budgetTemplate(company: string, fyName: string, months: string[], lines: BudgetLine[]): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "CFO Reporting";
  const ws = wb.addWorksheet("Budget", { views: [{ state: "frozen", xSplit: 3, ySplit: 4 }] });
  ws.getCell("A1").value = `${company}: budget ${fyName}`;
  ws.getCell("A1").font = { bold: true, size: 14, color: { argb: "FF0F2A44" } };
  ws.getCell("A2").value = "Fill in the monthly amounts (positive numbers for revenue and costs alike). Add new lines at the bottom with a blank Account ID. Don't change the header row.";
  ws.getCell("A2").font = { italic: true, color: { argb: "FF666666" } };
  const header = ws.getRow(4);
  header.values = [...HEADER, ...months.map(longMonth), "Total"];
  header.font = { bold: true };
  header.eachCell(c => { c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFEAF0F5" } }; c.border = { bottom: { style: "thin", color: { argb: "FF0F2A44" } } }; });
  const sorted = [...lines].sort((a, b) => CATEGORIES.indexOf(a.category) - CATEGORIES.indexOf(b.category) || a.name.localeCompare(b.name));
  const firstData = 5, rowsTotal = Math.max(sorted.length + 40, 60); // spare rows for new lines
  for (let i = 0; i < rowsTotal; i++) {
    const r = ws.getRow(firstData + i), l = sorted[i];
    if (l) r.values = [l.id.startsWith("custom:") ? "" : l.id, l.name, CATEGORY_LABEL[l.category], ...l.amounts];
    const lastCol = 3 + months.length;
    r.getCell(lastCol + 1).value = { formula: `SUM(D${firstData + i}:${ws.getColumn(lastCol).letter}${firstData + i})` };
    r.getCell(3).dataValidation = { type: "list", allowBlank: true, formulae: [`"${CATEGORIES.map(c => CATEGORY_LABEL[c]).join(",")}"`],
      showErrorMessage: true, errorTitle: "Category", error: "Choose a category from the list." };
    for (let c = 4; c <= lastCol + 1; c++) r.getCell(c).numFmt = "#,##0.00;(#,##0.00)";
  }
  ws.getColumn(1).width = 14; ws.getColumn(2).width = 38; ws.getColumn(3).width = 22;
  for (let c = 4; c <= 4 + months.length; c++) ws.getColumn(c).width = 13;
  ws.getColumn(1).font = { color: { argb: "FF888888" } };
  const info = wb.addWorksheet("How to use");
  [["How to use this template"], [""],
    ["1. Enter a monthly amount for each account on the Budget sheet. Use positive numbers for revenue and costs."],
    ["2. Keep the Account ID column as it is: it links each row to the QuickBooks account."],
    ["3. To budget something new, add a row at the bottom: leave Account ID blank, type a name and pick a category."],
    ["4. Save the file and use Import from Excel on the FP&A Edit budget tab. The import replaces the whole budget for this fiscal year."],
    [`Months covered: ${months.map(monthLabel).join(", ")}`]].forEach(r => info.addRow(r));
  info.getCell("A1").font = { bold: true, size: 13 }; info.getColumn(1).width = 110;
  return Buffer.from(await wb.xlsx.writeBuffer());
}

export class BudgetImportError extends Error {}
const cellNumber = (v: ExcelJS.CellValue): number | null => {
  if (v === null || v === undefined || v === "") return 0;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string") { const n = Number(v.replace(/[$,\s]/g, "").replace(/^\((.*)\)$/, "-$1")); return v.trim() === "" ? 0 : Number.isFinite(n) ? n : null; }
  if (typeof v === "object" && "result" in v) return cellNumber((v as { result?: ExcelJS.CellValue }).result ?? 0);
  return null;
};
const cellText = (v: ExcelJS.CellValue): string => {
  if (v === null || v === undefined) return "";
  if (typeof v === "object" && "richText" in v) return (v as ExcelJS.CellRichTextValue).richText.map(t => t.text).join("").trim();
  if (typeof v === "object" && "result" in v) return String((v as { result?: unknown }).result ?? "").trim();
  return String(v).trim();
};

/** Reads a filled-in template. Rows are matched to accounts by ID, then by name; unknown names become budget-only lines. */
export async function parseBudgetWorkbook(file: ArrayBuffer, months: string[], known: { id: string; name: string; category: Category }[]): Promise<{ lines: BudgetLine[]; skipped: string[] }> {
  const wb = new ExcelJS.Workbook();
  try { await wb.xlsx.load(file); } catch { throw new BudgetImportError("That file couldn't be read as an Excel workbook (.xlsx). Download the template, fill it in and save it as .xlsx."); }
  const ws = wb.getWorksheet("Budget") ?? wb.worksheets[0];
  if (!ws) throw new BudgetImportError("The workbook has no Budget sheet.");
  let headerRow = 0;
  ws.eachRow((row, n) => { if (!headerRow && cellText(row.getCell(1).value).toLowerCase() === "account id" && cellText(row.getCell(2).value).toLowerCase() === "account") headerRow = n; });
  if (!headerRow) throw new BudgetImportError("Couldn't find the header row (Account ID, Account, Category, months). Use the downloaded template without changing its header.");
  const header = ws.getRow(headerRow);
  const monthCols = months.map(m => {
    let col = 0;
    header.eachCell((c, i) => { if (!col && [longMonth(m), monthLabel(m)].map(x => x.toLowerCase()).includes(cellText(c.value).toLowerCase())) col = i; });
    return col;
  });
  const missing = months.filter((_, i) => !monthCols[i]);
  if (missing.length) throw new BudgetImportError(`This template is for a different fiscal year: it has no column for ${missing.map(longMonth).join(", ")}. Download the template for this year.`);
  const byId = new Map(known.map(k => [k.id, k])), byName = new Map(known.map(k => [k.name.toLowerCase(), k]));
  const lines = new Map<string, BudgetLine>(); const skipped: string[] = [];
  for (let r = headerRow + 1; r <= Math.min(ws.rowCount, headerRow + 3000); r++) {
    const row = ws.getRow(r);
    const id = cellText(row.getCell(1).value), name = cellText(row.getCell(2).value), catText = cellText(row.getCell(3).value);
    if (!id && !name) continue;
    const match = (id && byId.get(id)) || byName.get(name.toLowerCase());
    const category = fromLabel.get(catText.toLowerCase()) ?? match?.category;
    if (!category) { skipped.push(`Row ${r} (${name || id}): choose a category`); continue; }
    const amounts = monthCols.map(c => cellNumber(row.getCell(c).value));
    if (amounts.some(a => a === null)) { skipped.push(`Row ${r} (${name || id}): a month has text instead of a number`); continue; }
    const lineId = match?.id ?? `custom:${name.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 80)}`;
    const prev = lines.get(lineId);
    const vals = (amounts as number[]).map(a => Math.round(a * 100) / 100);
    if (prev) prev.amounts = prev.amounts.map((a, i) => Math.round((a + vals[i]!) * 100) / 100);
    else lines.set(lineId, { id: lineId, name: match?.name ?? name, category, amounts: vals });
  }
  if (!lines.size) throw new BudgetImportError(skipped.length ? `No rows could be imported. ${skipped.slice(0, 3).join("; ")}.` : "The Budget sheet has no account rows.");
  return { lines: [...lines.values()], skipped };
}
