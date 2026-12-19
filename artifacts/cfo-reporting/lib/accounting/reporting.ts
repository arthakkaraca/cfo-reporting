import "server-only";
import { and, eq, inArray, sql } from "drizzle-orm";
import { db, accountsTable, reportTemplatesTable, reportSectionsTable, reportLinesTable } from "@workspace/db";
import { z } from "zod";
import { AccessError, requireCompany, requireConnectionManager, type Tenant } from "../access";
import { AccountingError } from "./errors";
import { defaultHierarchies, legacyDetailNames, legacyPositions } from "./default-hierarchy";
import { isEligibleAccount, reportTypes, type ReportType } from "./statement-types";
import { statementStorage } from "./statement-storage";

export async function ensureReportingTemplate(tenant: Tenant, companyId: string, reportType: ReportType = "PROFIT_AND_LOSS") {
  requireConnectionManager(tenant);
  await requireCompany(tenant, companyId);
  const { assignments: assignmentTable } = statementStorage(reportType);
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${"report-template:" + tenant.organizationId}, 0))`);
    const findAssignments = () => tx.select({ templateId: assignmentTable.templateId, reportType: reportTemplatesTable.reportType })
      .from(assignmentTable)
      .innerJoin(reportTemplatesTable, and(
        eq(reportTemplatesTable.id, assignmentTable.templateId),
        eq(reportTemplatesTable.organizationId, assignmentTable.organizationId),
      ))
      .where(and(
        eq(assignmentTable.companyId, companyId),
        eq(assignmentTable.organizationId, tenant.organizationId),
      )).limit(2);
    const assertUnambiguous = (assignments: { templateId: string }[]) => {
      if (assignments.length > 1) throw new AccountingError(409, "statement_assignment_conflict", "This company has more than one template assigned to the same statement type. Existing mappings have not been changed.");
    };
    const existingAssignments = await findAssignments();
    assertUnambiguous(existingAssignments);
    if (existingAssignments.some((assignment) => assignment.reportType !== reportType)) {
      throw new AccountingError(409, "statement_type_conflict", "The assigned template has a different statement type. Existing assignments and mappings have not been changed.");
    }
    let [template] = await tx.select().from(reportTemplatesTable).where(and(
      eq(reportTemplatesTable.organizationId, tenant.organizationId), eq(reportTemplatesTable.key, reportType === "PROFIT_AND_LOSS" ? "management-pl" : "balance-sheet"),
    ));
    if (!template) {
      [template] = await tx.insert(reportTemplatesTable).values({ organizationId: tenant.organizationId, key: reportType === "PROFIT_AND_LOSS" ? "management-pl" : "balance-sheet", name: reportType === "PROFIT_AND_LOSS" ? "Management P&L" : "Balance Sheet", reportType }).returning();
    }
    if (!template) throw new Error("Template provisioning failed.");
    if (template.reportType !== reportType) throw new AccountingError(409, "statement_type_conflict", "The reporting template has a different statement type.");
    if (template.defaultsVersion < 1) {
      const existingSections = await tx.select().from(reportSectionsTable).where(eq(reportSectionsTable.templateId, template.id));
      for (const [position, definition] of defaultHierarchies[reportType].entries()) {
        let section = existingSections.find((s) => s.name === definition.name);
        if (!section) [section] = await tx.insert(reportSectionsTable).values({ templateId: template.id, name: definition.name, position: position * 100 }).returning();
        if (!section) throw new Error("Section provisioning failed.");
        const lines = [
          ...(definition.detail ?? []).map((name, i) => ({ name, kind: "DETAIL" as const, position: i * 100, calculationKey: null })),
          ...(definition.calculated ?? []).map((name, i) => ({ name, kind: "CALCULATED" as const, position: i * 100, calculationKey: name.toLowerCase().replaceAll(" ", "_") })),
          ...(definition.total ? [{ name: definition.total, kind: "SUBTOTAL" as const, position: 9900, calculationKey: null }] : []),
        ];
        const existingLines = await tx.select().from(reportLinesTable).where(eq(reportLinesTable.sectionId, section.id));
        for (const line of lines) {
          const legacyName = legacyDetailNames[line.name];
          const existing = existingLines.find((l) => l.name === line.name && l.kind === line.kind)
            ?? (legacyName ? existingLines.find((l) => l.name === legacyName && l.kind === line.kind) : undefined);
          if (!existing) {
            await tx.insert(reportLinesTable).values({ ...line, sectionId: section.id, templateId: template.id });
          } else {
            const fields: { name?: string; position?: number } = {};
            if (legacyName && existing.name === legacyName) fields.name = line.name;
            if (legacyPositions[existing.name] === existing.position) fields.position = line.position;
            if (Object.keys(fields).length) await tx.update(reportLinesTable).set(fields).where(eq(reportLinesTable.id, existing.id));
          }
        }
      }
      await tx.update(reportTemplatesTable).set({ defaultsVersion: 1 }).where(eq(reportTemplatesTable.id, template.id));
    }
    // Preserve a previously pinned/custom template instead of assigning a second
    // same-type default. The org advisory lock serializes all application writes.
    if (!existingAssignments.length) {
      await tx.insert(assignmentTable).values({ companyId, organizationId: tenant.organizationId, templateId: template.id }).onConflictDoNothing();
    }
    const assignments = await findAssignments();
    assertUnambiguous(assignments);
    const [assignment] = assignments;
    if (!assignment) throw new Error("Template assignment failed.");
    return assignment.templateId;
  });
}

// MEMBER reads must not provision assignments or upgrade a firm's shared defaults.
export async function readReportingTemplate(tenant: Tenant, companyId: string, reportType: ReportType) {
  await requireCompany(tenant, companyId);
  const { assignments } = statementStorage(reportType);
  const rows = await db.select({ template: reportTemplatesTable }).from(assignments)
    .innerJoin(reportTemplatesTable, and(
      eq(reportTemplatesTable.id, assignments.templateId),
      eq(reportTemplatesTable.organizationId, assignments.organizationId),
    ))
    .where(and(eq(assignments.companyId, companyId), eq(assignments.organizationId, tenant.organizationId)))
    .limit(2);
  if (rows.length > 1) throw new AccountingError(409, "statement_assignment_conflict", "This company has more than one template assigned to the same statement type. Existing mappings have not been changed.");
  const template = rows[0]?.template ?? null;
  if (template && template.reportType !== reportType) throw new AccountingError(409, "statement_type_conflict", "The assigned template has a different statement type. Existing assignments and mappings have not been changed.");
  return template;
}

const name = z.string().trim().min(1).max(200), id = z.string().uuid(), position = z.number().int().min(0).max(10000);
const parent = id.nullable();
const statement = { reportType: z.enum(reportTypes).default("PROFIT_AND_LOSS") };
const reportingSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("renameTemplate"), name, ...statement }).strict(),
  z.object({ action: z.literal("addSection"), name, position, ...statement }).strict(),
  z.object({ action: z.literal("updateSection"), id, name, position, ...statement }).strict(),
  z.object({ action: z.literal("addLine"), sectionId: id, name, position, parentLineId: parent, ...statement }).strict(),
  z.object({ action: z.literal("updateLine"), id, name, position, parentLineId: parent, ...statement }).strict(),
]);
const mappingSchema = z.object({ accountIds: z.array(id).min(1).max(1000), reportLineId: id.nullable(), reportType: z.enum(reportTypes).default("PROFIT_AND_LOSS") }).strict();

export async function saveMappings(tenant: Tenant, companyId: string, input: unknown) {
  requireConnectionManager(tenant);
  await requireCompany(tenant, companyId);
  const parsed = mappingSchema.safeParse(input);
  if (!parsed.success) throw new AccountingError(400, "invalid_mapping", "Select accounts and a valid reporting line.");
  const { reportLineId } = parsed.data, accountIds = [...new Set(parsed.data.accountIds)];
  const templateId = await ensureReportingTemplate(tenant, companyId, parsed.data.reportType);
  const { mappings: mappingTable } = statementStorage(parsed.data.reportType);
  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${"report-template:" + tenant.organizationId}, 0))`);
    const scoped = await tx.select({ id: accountsTable.id, accountType: accountsTable.accountType, classification: accountsTable.classification }).from(accountsTable).where(and(eq(accountsTable.companyId, companyId), inArray(accountsTable.id, accountIds)));
    if (scoped.length !== accountIds.length) throw new AccessError(404, "Account not found.");
    if (reportLineId === null) {
      await tx.delete(mappingTable).where(and(eq(mappingTable.companyId, companyId), eq(mappingTable.templateId, templateId), inArray(mappingTable.accountId, accountIds)));
      return;
    }
    const [line] = await tx.select().from(reportLinesTable).where(and(eq(reportLinesTable.id, reportLineId), eq(reportLinesTable.templateId, templateId)));
    if (!line) throw new AccessError(404, "Reporting line not found.");
    if (line.kind !== "DETAIL") throw new AccountingError(400, "non_detail_line", "Map accounts to a detail line, not a subtotal or calculated line.");
    if (scoped.some((account) => !isEligibleAccount(account, parsed.data.reportType))) throw new AccountingError(400, "account_statement_mismatch", "Select only accounts relevant to this statement type. Existing mappings have not been changed.");
    for (const accountId of accountIds) {
      await tx.insert(mappingTable).values({ companyId, accountId, templateId, reportLineId, mappedByUserId: tenant.userId })
        .onConflictDoUpdate({ target: [mappingTable.companyId, mappingTable.accountId], set: { reportLineId, mappedByUserId: tenant.userId, mappedAt: new Date() } });
    }
  });
}

export async function editReporting(tenant: Tenant, companyId: string, input: unknown) {
  requireConnectionManager(tenant);
  await requireCompany(tenant, companyId);
  const parsed = reportingSchema.safeParse(input);
  if (!parsed.success) throw new AccountingError(400, "invalid_reporting_edit", "Enter a name, order, and valid reporting hierarchy.");
  const data = parsed.data, templateId = await ensureReportingTemplate(tenant, companyId, parsed.data.reportType);
  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${"report-template:" + tenant.organizationId}, 0))`);
    if (data.action === "renameTemplate") {
      await tx.update(reportTemplatesTable).set({ name: data.name }).where(eq(reportTemplatesTable.id, templateId));
    } else if (data.action === "addSection") {
      await tx.insert(reportSectionsTable).values({ templateId, name: data.name, position: data.position });
    } else if (data.action === "updateSection") {
      const changed = await tx.update(reportSectionsTable).set({ name: data.name, position: data.position })
        .where(and(eq(reportSectionsTable.id, data.id), eq(reportSectionsTable.templateId, templateId))).returning({ id: reportSectionsTable.id });
      if (!changed.length) throw new AccessError(404, "Report section not found.");
    } else {
      const lines = await tx.select().from(reportLinesTable).where(eq(reportLinesTable.templateId, templateId));
      const current = data.action === "updateLine" ? lines.find((l) => l.id === data.id) : undefined;
      if (data.action === "updateLine" && !current) throw new AccessError(404, "Reporting line not found.");
      const sectionId = data.action === "addLine" ? data.sectionId : current!.sectionId;
      const [section] = await tx.select({ id: reportSectionsTable.id }).from(reportSectionsTable).where(and(eq(reportSectionsTable.id, sectionId), eq(reportSectionsTable.templateId, templateId)));
      if (!section) throw new AccessError(404, "Report section not found.");
      let ancestor = data.parentLineId;
      const visited = new Set<string>(current ? [current.id] : []);
      while (ancestor) {
        if (visited.has(ancestor)) throw new AccountingError(400, "hierarchy_cycle", "A reporting line cannot be its own ancestor.");
        visited.add(ancestor);
        const p = lines.find((l) => l.id === ancestor && l.sectionId === sectionId);
        if (!p) throw new AccessError(404, "Parent reporting line not found in this section.");
        ancestor = p.parentLineId;
      }
      const fields = { name: data.name, position: data.position, parentLineId: data.parentLineId };
      if (data.action === "addLine") await tx.insert(reportLinesTable).values({ ...fields, sectionId, templateId });
      else await tx.update(reportLinesTable).set(fields).where(eq(reportLinesTable.id, data.id));
    }
  });
}