import React from "react";
import SettingsClient from "@/components/shop/SettingsClient";
import { resolveUserShop } from "@/lib/auth/resolve-user-shop";

export const metadata = {
  title: "Settings | YourPrinter Shop",
  description: "Manage your shop details",
};

export default async function ShopSettingsPage() {
  const { shopId, isOwner } = await resolveUserShop();

  return <SettingsClient shopId={shopId} isOwner={isOwner} />;
}
