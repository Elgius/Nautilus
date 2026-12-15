import { ApiUnavailable } from "./api-unavailable";
import { getWorkspaceSession } from "@/lib/auth-server";
import { WorkspaceLoginRedirect } from "./workspace-login-redirect";
import { WorkspaceSessionProvider } from "./workspace-session";

export async function WorkspaceGate({
  children,
  returnTo,
}: {
  children: React.ReactNode;
  returnTo?: string;
}) {
  const result = await getWorkspaceSession();
  if (result.status === "unavailable") return <ApiUnavailable />;
  const session = result.data;
  if (!session?.activeOrganization)
    return <WorkspaceLoginRedirect returnTo={returnTo} signedIn={!!session} />;
  return (
    <WorkspaceSessionProvider
      key={`${session.user.id}:${session.activeOrganization.id}`}
      initialSession={session}
    >
      {children}
    </WorkspaceSessionProvider>
  );
}
