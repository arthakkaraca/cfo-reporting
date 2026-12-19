import { NextResponse } from "next/server";
import {
  QBO_SESSION_COOKIE,
  QBO_STATE_COOKIE,
} from "./config";

export function redirectToDashboard(
  result: "connected" | "error",
  reason?: string,
): NextResponse {
  const query = new URLSearchParams({ qbo: result });
  if (reason) query.set("reason", reason);

  // Use a relative Location so the Replit proxy's public origin is preserved.
  return new NextResponse(null, {
    status: 303,
    headers: {
      Location: `${process.env.BASE_PATH && process.env.BASE_PATH !== "/" ? process.env.BASE_PATH : ""}/companies?${query.toString()}`,
      "Cache-Control": "no-store",
    },
  });
}

export function clearOAuthStateCookie(response: NextResponse): void {
  response.cookies.set(QBO_STATE_COOKIE, "", {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: `${process.env.BASE_PATH && process.env.BASE_PATH !== "/" ? process.env.BASE_PATH : ""}/api/qbo/callback`,
    maxAge: 0,
  });
}

export function clearSessionCookie(response: NextResponse): void {
  response.cookies.set(QBO_SESSION_COOKIE, "", {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: 0,
  });
}