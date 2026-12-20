import React from "react";
import PricingClient from "@/components/shop/PricingClient";
import { resolveUserShop } from "@/lib/auth/resolve-user-shop";

export const metadata = {
  title: "Pricing & Services | YourPrinter Shop",
  description: "Manage pricing for every service available in your print shop.",
};

export default async function ShopPricingPage() {
  const { shopId, isOwner } = await resolveUserShop();

  return <PricingClient shopId={shopId} isOwner={isOwner} />;
}
