import type { NextConfig } from "next";

const configuredBasePath = process.env.BASE_PATH;

const nextConfig: NextConfig = {
  devIndicators: false,
  // OAuth callbacks include short-lived authorization codes in their query.
  // Disable dev request logging so callback URLs aren't written to the console.
  logging: { incomingRequests: false },
  // Replit preview hosts have nested subdomains; allow them and the local
  // preview origin so Next's HMR WebSocket is not blocked in development.
  allowedDevOrigins: ["**.replit.dev", "127.0.0.1"],
  ...(configuredBasePath && configuredBasePath !== "/"
    ? { basePath: configuredBasePath }
    : {}),
};

export default nextConfig;