import { Metadata } from "next";
import ReportsClient from "@/components/business/ReportsClient";
import { resolveUserShop } from "@/lib/auth/resolve-user-shop";

export const metadata: Metadata = {
  title: "Reports & Analytics | YourPrinter Shop",
  description: "View shop analytics and financial reports",
};

export default async function ReportsPage() {
  const { shopId } = await resolveUserShop();

  return <ReportsClient shopId={shopId} />;
}
