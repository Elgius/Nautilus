"use client";

import { redirect, usePathname, useSearchParams } from "next/navigation";
import { postLoginPath, safeReturnTo } from "@/lib/auth-routing";

export function WorkspaceLoginRedirect({ returnTo, signedIn }: { returnTo?: string; signedIn: boolean }) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const query = searchParams.toString();
  const destination = returnTo ?? `${pathname}${query ? `?${query}` : ""}`;
  if (signedIn) redirect(postLoginPath(destination, false));
  const next = safeReturnTo(destination);
  return redirect(`/login?${new URLSearchParams({ next })}`);
}
