import type { Metadata } from "next";
import { ClerkProvider } from "@clerk/nextjs";
import { headers } from "next/headers";
import {
  clerkBasePath,
  clerkProxyUrl,
  getClerkPublishableKey,
  getClerkRequestHost,
} from "../lib/clerk-config";
import "./globals.css";

export const metadata: Metadata = {
  title: "CFO Reporting",
  description:
    "A clearer view of your business finances, with QuickBooks Online reporting coming soon.",
  icons: {
    icon: "/favicon.svg",
  },
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const requestHeaders = await headers();
  const host = getClerkRequestHost(requestHeaders);

  return (
    <html lang="en">
      <body>
        <ClerkProvider
          publishableKey={getClerkPublishableKey(host)}
          proxyUrl={clerkProxyUrl}
          afterSignOutUrl={`${clerkBasePath}/`}
          signInUrl={`${clerkBasePath}/sign-in`}
          signUpUrl={`${clerkBasePath}/sign-up`}
          signInForceRedirectUrl={`${clerkBasePath}/workspaces`}
          signUpForceRedirectUrl={`${clerkBasePath}/workspaces`}
          localization={{
            signIn: {
              start: {
                title: "Welcome back",
                titleCombined: "Welcome back to CFO Reporting",
                subtitle: "Sign in to your finance workspace.",
                subtitleCombined: "Sign in to your CFO Reporting workspace.",
              },
            },
            signUp: {
              start: {
                title: "Create your account",
                titleCombined: "Join CFO Reporting",
                subtitle: "Set up your finance workspace.",
                subtitleCombined: "Create an account for your finance workspace.",
              },
            },
          }}
        >
          {children}
        </ClerkProvider>
      </body>
    </html>
  );
}