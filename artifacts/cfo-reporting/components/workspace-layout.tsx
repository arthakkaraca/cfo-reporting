import { redirect } from "next/navigation";
import { UserButton } from "@clerk/nextjs";
import { asc, eq } from "drizzle-orm";
import { db, companiesTable } from "@workspace/db";
import type { ReactNode } from "react";
import { AccessError, requireTenant } from "@/lib/tenant";
import ApplicationShell from "./application-shell";
import "../app/companies.css";

export default async function WorkspaceLayout({ children }: { children: ReactNode }) {
  let tenant;
  try { tenant = await requireTenant(); } catch (error) {
    if (!(error instanceof AccessError)) throw error;
    if (error.status === 401) redirect("/sign-in");
    return <main className="co-body"><h1>Firm access required</h1><p>{error.message}</p><UserButton /></main>;
  }
  const companies = await db.select({ id: companiesTable.id, name: companiesTable.name }).from(companiesTable)
    .where(eq(companiesTable.organizationId, tenant.organizationId)).orderBy(asc(companiesTable.name));
  const selectionScope = `${tenant.userId}:${tenant.organizationId}`;
  return <ApplicationShell key={selectionScope} selectionScope={selectionScope} organizationName={tenant.organizationName} companies={companies}>{children}</ApplicationShell>;
}