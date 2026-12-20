import React from "react";
import { resolveUserShop } from "@/lib/auth/resolve-user-shop";
import ShopHistoryClient from "@/components/shop/ShopHistoryClient";

export const metadata = {
  title: "Order History | YourPrinter Shop",
  description: "View and filter all print orders",
};

export default async function ShopHistoryPage() {
  const { shopId } = await resolveUserShop();

  return (
    <div className="flex-1 flex flex-col h-full bg-[#F8FAFC]">
      <ShopHistoryClient shopId={shopId} />
    </div>
  );
}
