/**
 * /api/cron/expire-orders (GET or POST)
 * Expires unpaid pending_payment orders older than 30 minutes ONLY after
 * authoritative Razorpay reconciliation confirms no captured payment exists.
 */

export const runtime = "nodejs";
export const maxDuration = 60;

import { NextRequest, NextResponse } from "next/server";
import { getServiceRoleClient } from "@/lib/supabase/admin";
import { expireStalePendingOrder } from "@/lib/orders/expire";
import { PAYMENT_EXPIRATION_MS } from "@/lib/policies/constants";

const BATCH_SIZE = 25;

async function handler(req: NextRequest) {
  const cronSecret = process.env.CRON_SECRET?.trim();
  if (!cronSecret || req.headers.get("authorization") !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const supabase = getServiceRoleClient();
  const cutoffIso = new Date(Date.now() - PAYMENT_EXPIRATION_MS).toISOString();

  let { data: staleOrders, error } = await supabase
    .from("orders")
    .select("id")
    .in("status", ["pending_payment", "payment_outcome_unknown"])
    .or(`payment_expires_at.lte.${new Date().toISOString()},created_at.lte.${cutoffIso}`)
    .order("created_at", { ascending: true })
    .limit(BATCH_SIZE);

  if (error?.code === "42703") {
    const fallback = await supabase
      .from("orders")
      .select("id")
      .eq("status", "pending_payment")
      .lte("created_at", cutoffIso)
      .order("created_at", { ascending: true })
      .limit(BATCH_SIZE);
    staleOrders = fallback.data;
    error = fallback.error;
  }

  if (error) {
    return NextResponse.json({ error: "Failed to query expired orders" }, { status: 500 });
  }

  const tally = {
    checked: staleOrders?.length ?? 0,
    expired: 0,
    recoveredPaid: 0,
    skippedUncertain: 0,
    notExpired: 0,
    alreadyProcessed: 0,
  };

  for (const row of staleOrders ?? []) {
    const res = await expireStalePendingOrder(row.id);
    if (res.outcome === "expired") tally.expired += 1;
    else if (res.outcome === "recovered_paid") tally.recoveredPaid += 1;
    else if (res.outcome === "uncertain_skipped") tally.skippedUncertain += 1;
    else if (res.outcome === "not_expired") tally.notExpired += 1;
    else if (res.outcome === "already_processed") tally.alreadyProcessed += 1;
  }

  return NextResponse.json(tally);
}

export async function GET(req: NextRequest) {
  return handler(req);
}

export async function POST(req: NextRequest) {
  return handler(req);
}
