import { ApiUnavailable } from "@/components/auth/api-unavailable";
import { Suspense } from "react";
import { redirect } from "next/navigation";
import { getWorkspaceSession } from "@/lib/auth-server";
import { invitationPath, postLoginPath } from "@/lib/auth-routing";
import { LoginForm } from "@/components/auth/login-form";
import { AuthLoading } from "@/components/auth/auth-shell";

export const metadata = { title: "Sign in — Nautilus" };

async function LoginRoute({
  searchParams,
}: {
  searchParams: Promise<{ invitationId?: string; next?: string | string[] }>;
}) {
  const [params, result] = await Promise.all([
    searchParams,
    getWorkspaceSession(),
  ]);
  if (result.status === "unavailable") return <ApiUnavailable />;
  const session = result.data;
  if (session)
    redirect(
      params.invitationId
        ? invitationPath(params.invitationId)
        : postLoginPath(
            Array.isArray(params.next) ? params.next[0] : params.next,
            !!session.activeOrganization,
          ),
    );
  return <LoginForm />;
}

export default function Page(props: {
  searchParams: Promise<{ invitationId?: string; next?: string | string[] }>;
}) {
  return (
    <Suspense fallback={<AuthLoading message="Opening sign in…" />}>
      <LoginRoute {...props} />
    </Suspense>
  );
}
