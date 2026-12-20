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

export function getRouteRedirectPath(
  pathname: string,
  role: VerifiedAppRole | null
): string | null {
  const isShopRoute = pathname.startsWith("/shop") || pathname.startsWith("/dashboard");
  const isCustomerRoute = pathname.startsWith("/customer");
  const isAdminRoute = pathname.startsWith("/admin");
  const isAuthEntry = pathname.startsWith("/auth/login") || pathname.startsWith("/auth/signup");

  if ((isShopRoute || isCustomerRoute || isAdminRoute) && !role) {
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
