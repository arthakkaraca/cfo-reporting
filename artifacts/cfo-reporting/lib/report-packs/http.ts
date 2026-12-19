import "server-only";
import { NextRequest, NextResponse } from "next/server";

export const basePath = () => (process.env.BASE_PATH && process.env.BASE_PATH !== "/" ? process.env.BASE_PATH : "");

export function sameOrigin(request: NextRequest): boolean {
  const origin = request.headers.get("origin");
  const host = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim() ?? request.headers.get("host");
  try { return !!origin && new URL(origin).host === host && request.headers.get("sec-fetch-site") !== "cross-site"; } catch { return false; }
}

/** Relative redirect so the Replit proxy's public origin is preserved. */
export function redirectToReportPacks(params: Record<string, string>, returnTo?: string | null): NextResponse {
  const query = new URLSearchParams(params);
  const target = returnTo && /^\/companies\/[0-9a-f-]{36}\/report-packs$/i.test(returnTo) ? returnTo : "/report-packs";
  return new NextResponse(null, { status: 303, headers: { Location: `${basePath()}${target}?${query}`, "Cache-Control": "no-store" } });
}
