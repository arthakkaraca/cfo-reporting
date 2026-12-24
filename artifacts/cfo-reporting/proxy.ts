import { clerkMiddleware } from "@clerk/nextjs/server";
import { publishableKeyFromHost } from "@clerk/shared/keys";
import { NextResponse } from "next/server";
import {
  clerkBasePath,
  clerkProxyUrl,
  getClerkRequestHost,
} from "./lib/clerk-config";

const signInPath = `${clerkBasePath}/sign-in`;

export default clerkMiddleware(
  async (auth, request) => {
    const pathname = clerkBasePath
      ? request.nextUrl.pathname.slice(clerkBasePath.length) || "/"
      : request.nextUrl.pathname;
    const isCompanyPage =
      pathname === "/companies" || pathname.startsWith("/companies/");
    const isWorkspacePage =
      pathname === "/workspaces" || pathname.startsWith("/workspaces/") ||
      pathname === "/report-packs" || pathname === "/fpa" || pathname === "/analytics" || pathname === "/bookkeeping" || pathname === "/home" ||
      pathname === "/portal" || pathname.startsWith("/portal/");
    const isQboApi =
      pathname === "/api/qbo" || pathname.startsWith("/api/qbo/") ||
      pathname.startsWith("/api/google/");

    const { userId } = await auth();
    if (!isCompanyPage && !isWorkspacePage && !isQboApi) {
      return NextResponse.next();
    }

    if (userId) {
      return NextResponse.next();
    }

    if (isQboApi) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const signInUrl = new URL(signInPath, request.url);
    signInUrl.searchParams.set(
      "redirect_url",
      `${request.nextUrl.pathname}${request.nextUrl.search}`,
    );
    return NextResponse.redirect(signInUrl);
  },
  (request) => ({
    publishableKey: publishableKeyFromHost(
      getClerkRequestHost(request.headers),
      process.env.CLERK_PUBLISHABLE_KEY,
    ),
    proxyUrl: clerkProxyUrl || undefined,
  }),
);

export const config = {
  matcher: [
    "/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)",
    "/(api|trpc)(.*)",
  ],
};