import { redirect } from "next/navigation";
import { resolveUserShop } from "@/lib/auth/resolve-user-shop";
import { PrintingServicesSettingsClient } from "@/components/shop/PrintingServicesSettingsClient";

export default async function PrintingServicesSettingsPage() {
  const { shopId, isOwner, staffRole } = await resolveUserShop();
  if (!isOwner && staffRole !== "manager") {
    redirect("/shop/orders");
  }

  return <PrintingServicesSettingsClient shopId={shopId} isOwner={isOwner} />;
}
