import React from "react";
import OrdersListClient from "@/components/customer/OrdersListClient";
import { createClient } from "@/lib/supabase/server";
import { getDisplayOrderNumber } from "@/lib/orders/order-number";

export const dynamic = 'force-dynamic';

export default async function OrdersPage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();

  if (!user) {
    // If not authenticated, redirect or show error
    // (Assuming middleware might also catch this, but safe to check)
    throw new Error("You must be logged in to view your orders.");
  }

  let allOrders: any[] = [];
  const { data, error } = await supabase
    .from("orders")
    .select(
      "*, shop:shops(id, name, address, logo_url), document:documents(id, original_filename, page_count)"
    )
    .eq("student_id", user.id)
    .order("created_at", { ascending: false })
    .limit(50);
  
  if (error) {
    console.error("Database connection failed:", error);
    throw new Error("Unable to load your orders.");
  }

  if (data) {
    allOrders = data.map((o: any) => {
      const shopObj = Array.isArray(o.shop) ? o.shop[0] : o.shop;
      const docObj = Array.isArray(o.document) ? o.document[0] : o.document;
      return {
        ...o,
        shop: shopObj ?? null,
        document: docObj ?? null,
        orderNumber: getDisplayOrderNumber(o),
        createdAt: o.created_at,
        totalPages: docObj?.page_count || 1,
        colorMode: o.print_options?.color || "bw",
        copies: o.print_options?.copies || 1,
      };
    });
  }

  return <OrdersListClient initialOrders={allOrders} studentId={user.id} />;
}
