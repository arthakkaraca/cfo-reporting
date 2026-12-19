import { auth } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import LandingView from "@/components/landing-view";

export default async function HomePage() {
  const { userId } = await auth();
  if (userId) redirect("/workspaces");
  return <LandingView />;
}