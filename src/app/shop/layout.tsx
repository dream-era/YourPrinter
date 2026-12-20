import React from "react";
import { resolveUserShop } from "@/lib/auth/resolve-user-shop";
import { getServiceRoleClient } from "@/lib/supabase/admin";
import BusinessShell from "@/components/business/BusinessShell";

export default async function BusinessLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const { shopId, isOwner, staffRole } = await resolveUserShop();
  const admin = getServiceRoleClient();
  const { data: shop } = await admin
    .from("shops")
    .select("name, status")
    .eq("id", shopId)
    .maybeSingle();

  return (
    <BusinessShell
      shopId={shopId}
      shopName={shop?.name || "Print Shop"}
      shopStatus={shop?.status || "active"}
      isOwner={isOwner}
      staffRole={staffRole}
    >
      {children}
    </BusinessShell>
  );
}
