import { redirect } from "next/navigation";
import { auth } from "@clerk/nextjs/server";
import { UserButton } from "@clerk/nextjs";
import { AccessError } from "@/lib/access";
import { requireViewer } from "@/lib/portal/access";
export const dynamic = "force-dynamic";

// Where sign-in lands: firm staff go to their workspaces, invited clients to their dashboard.
export default async function Home() {
  const { userId } = await auth();
  if (!userId) redirect("/sign-in");
  let destination = "/workspaces", message: string | null = null;
  try {
    const viewer = await requireViewer();
    if (viewer.kind === "client") destination = viewer.companyIds.length === 1 ? `/portal/${viewer.companyIds[0]}` : "/portal";
  } catch (error) {
    if (!(error instanceof AccessError)) throw error;
    message = error.message;
  }
  if (!message) redirect(destination);
  return <main className="co-body" style={{ paddingTop: 48 }}><h1>No access yet</h1><p className="co-copy">{message}</p><div style={{ marginTop: 20 }}><UserButton /></div></main>;
}
