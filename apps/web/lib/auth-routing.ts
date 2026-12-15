export const WORKSPACE_PATH = "/workspace";

// Only known application destinations are allowed after login.
export function safeReturnTo(value: string | null | undefined) {
  if (
    !value ||
    !value.startsWith("/") ||
    value.startsWith("//") ||
    value.includes("\\")
  )
    return WORKSPACE_PATH;
  try {
    const url = new URL(value, "https://nautilus.invalid");
    if (url.origin !== "https://nautilus.invalid") return WORKSPACE_PATH;
    const pathname = url.pathname === "/" ? WORKSPACE_PATH : url.pathname;
    if (
      ![
        WORKSPACE_PATH,
        "/dashboard",
        "/calendar",
        "/kanban",
        "/organizations",
        "/accept-invitation",
      ].includes(pathname) &&
      !/^\/room-id=[\w%-]+$/.test(url.pathname)
    )
      return WORKSPACE_PATH;
    return pathname + url.search;
  } catch {
    return WORKSPACE_PATH;
  }
}

export function postLoginPath(next: string | null | undefined, hasActiveOrganization: boolean) {
  const destination = safeReturnTo(next);
  if (hasActiveOrganization || destination.split("?")[0] === "/organizations")
    return destination;
  return destination === WORKSPACE_PATH
    ? "/organizations"
    : `/organizations?${new URLSearchParams({ next: destination })}`;
}

export function invitationPath(id: string) {
  return `/accept-invitation?${new URLSearchParams({ invitationId: id })}`;
}

export function loginPath(invitationId?: string | null) {
  return invitationId
    ? `/login?${new URLSearchParams({ invitationId })}`
    : "/login";
}
