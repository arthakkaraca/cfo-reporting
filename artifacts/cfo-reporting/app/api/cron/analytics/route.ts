import { timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { refreshStale } from "@/lib/analytics/service";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

// Nightly analytics refresh, called by a scheduler with "Authorization: Bearer <ANALYTICS_CRON_SECRET>".
// No user session: the secret is the only way in, and it is compared in constant time.
export async function POST(request: NextRequest) {
  const secret = process.env.ANALYTICS_CRON_SECRET?.trim();
  if (!secret || secret.length < 24) return NextResponse.json({ error: "Nightly refresh is not configured." }, { status: 503 });
  const given = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  const a = Buffer.from(given), b = Buffer.from(secret);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return NextResponse.json(await refreshStale(), { headers: { "Cache-Control": "no-store" } });
}
