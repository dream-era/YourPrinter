import { Metadata } from "next";
import DiscoverShopsClient from "@/components/customer/DiscoverShopsClient";

export const metadata: Metadata = {
  title: "Browse Print Shops | YourPrinter",
  description: "Explore verified print shops, live crowd times, services, and starting prices.",
};

export default function DiscoverShopsPage() {
  return <DiscoverShopsClient />;
}
