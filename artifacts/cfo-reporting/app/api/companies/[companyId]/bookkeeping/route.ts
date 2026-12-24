import { NextRequest } from "next/server";
import { accountingRequest } from "@/lib/accounting/http";
import { booksAction, getBooksView } from "@/lib/books/service";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;
export async function GET(request: NextRequest, context: { params: Promise<{ companyId: string }> }) {
  return accountingRequest(request, context.params, false, (tenant, companyId) => getBooksView(tenant, companyId));
}
// Check QuickBooks, approve and post, undo, rules and settings. Posting and undo also require OWNER or ADMIN (checked in the service).
export async function POST(request: NextRequest, context: { params: Promise<{ companyId: string }> }) {
  return accountingRequest(request, context.params, true, booksAction);
}
