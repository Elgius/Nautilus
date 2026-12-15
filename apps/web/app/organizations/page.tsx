import { ApiUnavailable } from "@/components/auth/api-unavailable";
import { Suspense } from "react";
import { postLoginPath } from "@/lib/auth-routing";
import { requireSession } from "@/lib/auth-server";
import { OrganizationPicker } from "@/components/auth/organization-picker";
import { AuthLoading } from "@/components/auth/auth-shell";

export const metadata = { title: "Choose your organisation — Nautilus" };

type Props = { searchParams: Promise<{ next?: string | string[] }> };

async function Organizations({ searchParams }: Props) {
  const params = await searchParams;
  const next = Array.isArray(params.next) ? params.next[0] : params.next;
  const result = await requireSession(postLoginPath(next, false));
  if (result.status === "unavailable") return <ApiUnavailable />;
  return <OrganizationPicker initialSession={result.data} next={next} />;
}
export default function Page(props: Props) {
  return (
    <Suspense fallback={<AuthLoading message="Loading your organisations…" />}>
      <Organizations {...props} />
    </Suspense>
  );
}
