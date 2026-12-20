import { Metadata } from "next";
import StaffClient from "@/components/business/StaffClient";
import { resolveUserShop } from "@/lib/auth/resolve-user-shop";

export const metadata: Metadata = {
  title: "Employees | YourPrinter Shop",
  description: "Manage your shop staff",
};

export default async function StaffPage() {
  const { shopId, isOwner } = await resolveUserShop();

  return <StaffClient shopId={shopId} isOwner={isOwner} />;
}
