import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getServiceRoleClient } from "@/lib/supabase/admin";
import { getAuthenticatedUser } from "@/lib/auth/get-authenticated-user";
import { extractStaffTokenFromRequest, verifyStaffToken } from "@/lib/auth/staff-jwt";

const MAX_MESSAGE_LENGTH = 1000;

const OrderIdSchema = z.string().uuid("Invalid order ID");
const ChatMessageSchema = z.object({
  message: z
    .string()
    .trim()
    .min(1, "Message is required")
    .max(MAX_MESSAGE_LENGTH, `Message must be ${MAX_MESSAGE_LENGTH} characters or fewer`),
});

async function authorizeOrderChat(req: NextRequest, rawOrderId: string) {
  const user = await getAuthenticatedUser(req);
  const staffToken = !user ? extractStaffTokenFromRequest(req) : null;
  const staffPayload = staffToken ? verifyStaffToken(staffToken) : null;

  if (!user && !staffPayload) {
    return { ok: false as const, status: 401, error: "Not authenticated" };
  }

  const parsedOrderId = OrderIdSchema.safeParse(rawOrderId);
  if (!parsedOrderId.success) {
    return { ok: false as const, status: 400, error: "Invalid order ID" };
  }

  const supabase = getServiceRoleClient();

  const { data: order, error: orderError } = await supabase
    .from("orders")
    .select("id, shop_id, student_id")
    .eq("id", parsedOrderId.data)
    .maybeSingle();

  if (orderError) {
    return { ok: false as const, status: 500, error: "Failed to verify order access" };
  }
  if (!order) {
    return { ok: false as const, status: 404, error: "Order not found" };
  }

  let authorizedUserId: string | null = null;

  if (staffPayload) {
    if (staffPayload.shopId === order.shop_id) {
      const { data: staffRow, error: staffError } = await supabase
        .from("shop_staff")
        .select("id, user_id")
        .eq("id", staffPayload.staffId)
        .eq("shop_id", order.shop_id)
        .eq("active", true)
        .maybeSingle();

      if (staffError) {
        return { ok: false as const, status: 500, error: "Failed to verify staff access" };
      }
      if (staffRow) {
        authorizedUserId = staffRow.user_id || staffPayload.userId;
      }
    }
  } else if (user) {
    if (order.student_id === user.id) {
      authorizedUserId = user.id;
    } else {
      const { data: shop, error: shopError } = await supabase
        .from("shops")
        .select("id, owner_id")
        .eq("id", order.shop_id)
        .maybeSingle();

      if (shopError) {
        return { ok: false as const, status: 500, error: "Failed to verify shop ownership" };
      }

      if (shop?.owner_id === user.id) {
        authorizedUserId = user.id;
      } else {
        const { data: staffRow, error: staffError } = await supabase
          .from("shop_staff")
          .select("id")
          .eq("shop_id", order.shop_id)
          .eq("user_id", user.id)
          .eq("active", true)
          .maybeSingle();

        if (staffError) {
          return { ok: false as const, status: 500, error: "Failed to verify staff membership" };
        }

        if (staffRow) {
          authorizedUserId = user.id;
        }
      }
    }
  }

  if (!authorizedUserId) {
    return { ok: false as const, status: 403, error: "You do not have access to this order" };
  }

  return { ok: true as const, supabase, order, userId: authorizedUserId };
}

export async function GET(req: NextRequest, { params }: { params: Promise<{ orderId: string }> }) {
  try {
    const { orderId } = await params;
    const auth = await authorizeOrderChat(req, orderId);
    if (!auth.ok) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    const { data, error } = await auth.supabase
      .from("order_status_history")
      .select("id, note, created_at, changed_by")
      .eq("order_id", auth.order.id)
      .eq("from_status", "chat")
      .order("created_at", { ascending: true });

    if (error) {
      return NextResponse.json({ error: "Failed to load chat messages" }, { status: 500 });
    }

    return NextResponse.json({ messages: data ?? [], viewerUserId: auth.userId });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Failed to load chat messages";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ orderId: string }> }) {
  try {
    const { orderId } = await params;

    // 1. Validate message input before database operations.
    const body = await req.json().catch(() => null);
    const parsedBody = ChatMessageSchema.safeParse(body);
    if (!parsedBody.success) {
      // Authenticate first so unauthenticated callers still receive 401 before 400 if unauthenticated
      const user = await getAuthenticatedUser(req);
      const staffToken = !user ? extractStaffTokenFromRequest(req) : null;
      const staffPayload = staffToken ? verifyStaffToken(staffToken) : null;
      if (!user && !staffPayload) {
        return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
      }
      const issueMessage = parsedBody.error.issues[0]?.message ?? "Invalid message";
      return NextResponse.json({ error: issueMessage }, { status: 400 });
    }

    // 2. Authenticate & authorize participant before service-role write.
    const auth = await authorizeOrderChat(req, orderId);
    if (!auth.ok) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    // 3. Perform the service-role insert only after authorization succeeds.
    const { data, error } = await auth.supabase
      .from("order_status_history")
      .insert({
        order_id: auth.order.id,
        from_status: "chat",
        to_status: "chat",
        changed_by: auth.userId,
        note: parsedBody.data.message,
      })
      .select("id, note, created_at, changed_by")
      .single();

    if (error) {
      return NextResponse.json({ error: "Failed to save chat message" }, { status: 500 });
    }

    return NextResponse.json({ success: true, message: data });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Failed to send chat message";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
