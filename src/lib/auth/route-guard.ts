export type VerifiedAppRole = "student" | "owner" | "staff" | "admin";

export interface RoleResolutionInput {
  profileRole?: string | null;
  ownsShop?: boolean;
  isActiveStaff?: boolean;
  appMetadataRole?: string | null;
}

/**
 * Resolves the user's effective application role strictly from server-verified
 * database records and server-only app_metadata (never user-editable user_metadata).
 */
export function resolveVerifiedRole(input: RoleResolutionInput): VerifiedAppRole {
  if (input.appMetadataRole === "admin") {
    return "admin";
  }
  if (input.ownsShop || input.profileRole === "owner") {
    return "owner";
  }
  if (input.isActiveStaff || input.profileRole === "staff") {
    return "staff";
  }
  return "student";
}

export interface RouteRedirectOptions {
  hasAuthErrorParam?: boolean;
  sessionCheckFailed?: boolean;
}

export function getRouteRedirectPath(
  pathname: string,
  role: VerifiedAppRole | null,
  options?: RouteRedirectOptions
): string | null {
  const isShopRoute = pathname.startsWith("/shop") || pathname.startsWith("/dashboard");
  const isCustomerRoute = pathname.startsWith("/customer");
  const isAdminRoute = pathname.startsWith("/admin");
  const isAuthEntry = pathname.startsWith("/auth/login") || pathname.startsWith("/auth/signup");

  // Never bounce away from /auth/login or /auth/signup when a timeout or auth error banner is active
  if (isAuthEntry && (options?.hasAuthErrorParam || options?.sessionCheckFailed)) {
    return null;
  }

  // Fail closed on protected routes if session/role check timed out or errored
  if ((isShopRoute || isCustomerRoute || isAdminRoute) && (!role || options?.sessionCheckFailed)) {
    return "/auth/login";
  }

  if (!role) return null;

  if (isAdminRoute && role !== "admin") {
    return role === "owner" || role === "staff" ? "/shop/orders" : "/customer/shops";
  }

  if (isShopRoute && role === "student") {
    return "/customer/shops";
  }

  if (isCustomerRoute && (role === "owner" || role === "staff")) {
    return "/shop/orders";
  }

  if (isAuthEntry) {
    return role === "owner" || role === "staff" ? "/shop/orders" : "/customer/shops";
  }

  return null;
}
