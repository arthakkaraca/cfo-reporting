import assert from "node:assert/strict";
import ExcelJS from "exceljs";
import { budgetTemplate, parseBudgetWorkbook, BudgetImportError } from "./excel";
import { fiscalMonths } from "./engine";
(async () => {
  const months = fiscalMonths(2026, 1);
  const lines = [{ id: "1", name: "Sales", category: "Income" as const, amounts: Array(12).fill(1000) },
                 { id: "22", name: "Rent", category: "Expenses" as const, amounts: Array(12).fill(300) }];
  const buf = await budgetTemplate("Brava", "FY2026", months, lines);
  // Simulate a person filling it in.
  const wb = new ExcelJS.Workbook(); await wb.xlsx.load(buf);
  const ws = wb.getWorksheet("Budget")!;
  assert.deepEqual(ws.getRow(4).values?.slice?.(1, 5), ["Account ID", "Account", "Category", "Jan 2026"]);
  ws.getRow(5).getCell(4).value = 1500;                     // Sales Jan
  ws.getRow(6).getCell(5).value = "$1,250.50";              // Rent Feb, typed as text with $
  ws.getRow(7).values = ["", "Software subscriptions", "Operating expenses", 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99];
  ws.getRow(8).values = ["", "Mystery", "", 1];             // no category → skipped
  ws.getRow(9).values = ["", "Bad numbers", "Operating expenses", "abc"]; // text → skipped
  const filled = await wb.xlsx.writeBuffer();
  const known = [...lines.map(l => ({ id: l.id, name: l.name, category: l.category })), { id: "50", name: "Payroll", category: "Expenses" as const }];
  const out = await parseBudgetWorkbook(filled as ArrayBuffer, months, known);
  const get = (name: string) => out.lines.find(l => l.name === name)!;
  assert.equal(get("Sales").amounts[0], 1500); assert.equal(get("Sales").amounts[1], 1000);
  assert.equal(get("Rent").amounts[1], 1250.5);
  assert.equal(get("Software subscriptions").id, "custom:software-subscriptions");
  assert.equal(get("Software subscriptions").category, "Expenses");
  assert.equal(out.lines.length, 3);
  assert.equal(out.skipped.length, 2);
  // Wrong fiscal year template is refused.
  await assert.rejects(parseBudgetWorkbook(filled as ArrayBuffer, fiscalMonths(2027, 1), known), BudgetImportError);
  // Not an Excel file.
  await assert.rejects(parseBudgetWorkbook(new TextEncoder().encode("hello").buffer as ArrayBuffer, months, known), BudgetImportError);
  // Re-export → re-import round trip keeps custom lines (matched by name).
  const again = await parseBudgetWorkbook(await budgetTemplate("Brava", "FY2026", months, out.lines) as unknown as ArrayBuffer, months, [...known, { id: "custom:software-subscriptions", name: "Software subscriptions", category: "Expenses" }]);
  assert.equal(again.lines.find(l => l.name === "Software subscriptions")!.id, "custom:software-subscriptions");
  assert.equal(again.lines.length, 3);
  console.log("PASS fpa excel");
})().catch(e => { console.error(e); process.exit(1); });
