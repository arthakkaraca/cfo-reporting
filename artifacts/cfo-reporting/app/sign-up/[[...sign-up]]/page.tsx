import { headers } from "next/headers";
import { AuthPage } from "../../auth-page";
import {
  clerkBasePath,
  getClerkLogoUrl,
} from "../../../lib/clerk-config";

export default async function SignUpPage() {
  const requestHeaders = await headers();

  return (
    <AuthPage
      mode="sign-up"
      basePath={clerkBasePath}
      logoImageUrl={getClerkLogoUrl(requestHeaders)}
    />
  );
}