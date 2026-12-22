export interface RawProfileRecord {
  id?: string | null;
  role?: string | null;
  full_name?: string | null;
  fullName?: string | null;
  email?: string | null;
  phone?: string | null;
  avatar_url?: string | null;
  avatarUrl?: string | null;
}

export interface AuthUserFallback {
  id?: string | null;
  email?: string | null;
  phone?: string | null;
  user_metadata?: {
    full_name?: string | null;
    name?: string | null;
    avatar_url?: string | null;
    picture?: string | null;
    phone?: string | null;
  } | null;
}

export interface NormalizedProfile {
  id?: string;
  role?: string;
  fullName: string;
  email: string;
  phone: string;
  avatarUrl: string;
}

export function normalizeProfile(
  profile: RawProfileRecord | null | undefined,
  authUser?: AuthUserFallback | null
): NormalizedProfile {
  const email =
    profile?.email ||
    authUser?.email ||
    "";

  const fallbackName =
    authUser?.user_metadata?.full_name ||
    authUser?.user_metadata?.name ||
    (email ? email.split("@")[0] : "") ||
    "User";

  const fullName =
    profile?.fullName ||
    profile?.full_name ||
    fallbackName;

  const hasExplicitProfileAvatarKey = Boolean(
    profile && ("avatar_url" in profile || "avatarUrl" in profile)
  );
  const explicitAvatar = profile?.avatarUrl ?? profile?.avatar_url;
  const avatarUrl = hasExplicitProfileAvatarKey
    ? explicitAvatar || ""
    : authUser?.user_metadata?.avatar_url || authUser?.user_metadata?.picture || "";

  const phone =
    profile?.phone ||
    authUser?.user_metadata?.phone ||
    authUser?.phone ||
    "";

  return {
    ...(profile?.id || authUser?.id ? { id: (profile?.id || authUser?.id) ?? undefined } : {}),
    ...(profile?.role ? { role: profile.role } : {}),
    fullName,
    email,
    phone,
    avatarUrl,
  };
}
