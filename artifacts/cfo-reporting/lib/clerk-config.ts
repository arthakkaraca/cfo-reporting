import "server-only";

import { publishableKeyFromHost } from "@clerk/shared/keys";

export const clerkProxyUrl = process.env.CLERK_PROXY_URL ?? "";

export const clerkBasePath =
  process.env.BASE_PATH && process.env.BASE_PATH !== "/"
    ? process.env.BASE_PATH.replace(/\/$/, "")
    : "";

export function getClerkRequestHost(requestHeaders: Headers): string {
  return (
    requestHeaders.get("x-forwarded-host") ??
    requestHeaders.get("host") ??
    ""
  )
    .split(",")[0]
    .trim();
}

export function getClerkPublishableKey(host: string): string {
  const publishableKey = publishableKeyFromHost(
    host,
    process.env.CLERK_PUBLISHABLE_KEY,
  );

  if (!publishableKey) {
    throw new Error("Missing CLERK_PUBLISHABLE_KEY for Clerk authentication.");
  }

  return publishableKey;
}

export function getClerkLogoUrl(requestHeaders: Headers): string {
  const host = getClerkRequestHost(requestHeaders);
  const protocol =
    requestHeaders.get("x-forwarded-proto")?.split(",")[0]?.trim() ?? "https";

  if (!host) {
    throw new Error("Cannot determine request host for the Clerk logo URL.");
  }

  return `${protocol}://${host}${clerkBasePath}/logo.svg`;
}