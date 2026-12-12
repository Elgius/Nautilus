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

export function invitationPath(id: string) {
  return `/accept-invitation?${new URLSearchParams({ invitationId: id })}`;
}

export function loginPath(invitationId?: string | null) {
  return invitationId
    ? `/login?${new URLSearchParams({ invitationId })}`
    : "/login";
}
