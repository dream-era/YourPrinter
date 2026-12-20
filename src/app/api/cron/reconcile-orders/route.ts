/**
 * /api/cron/reconcile-orders  (GET or POST)
 * Sweeps orders stuck in pending_payment for 2 minutes - 48 hours and asks
 * Razorpay whether they were actually paid. Vercel Cron calls this with
 * HTTP GET and an "Authorization: Bearer $CRON_SECRET" header.
 */

export const runtime = "nodejs";
export const maxDuration = 60;

import { NextRequest, NextResponse } from "next/server";
import { getServiceRoleClient } from "@/lib/supabase/server";
import { reconcileOrderPayment } from "@/lib/orders/reconcile";

const BATCH_SIZE = 25;

async function handler(req: NextRequest) {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret || req.headers.get("authorization") !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const supabase = getServiceRoleClient();
  const newestAllowed = new Date(Date.now() - 2 * 60 * 1000).toISOString();
  const oldestAllowed = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString();

  const { data: stuck, error } = await supabase
    .from("orders")
    .select("id")
    .eq("status", "pending_payment")
    .not("razorpay_order_id", "is", null)
    .lt("created_at", newestAllowed)
    .gt("created_at", oldestAllowed)
    .order("created_at", { ascending: true })
    .limit(BATCH_SIZE);

  if (error) {
    return NextResponse.json({ error: "Failed to load stuck orders" }, { status: 500 });
  }

  const tally: Record<string, number> = {};
  for (const row of stuck ?? []) {
    const res = await reconcileOrderPayment(row.id); // sequential: stays under Razorpay rate limits
    tally[res.outcome] = (tally[res.outcome] ?? 0) + 1;
  }

  return NextResponse.json({ checked: stuck?.length ?? 0, outcomes: tally });
}

export async function GET(req: NextRequest) {
  return handler(req);
}
export async function POST(req: NextRequest) {
  return handler(req);
}
