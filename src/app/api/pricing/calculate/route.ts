import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getAuthenticatedUser } from "@/lib/auth/get-authenticated-user";
import { requireShopPermission } from "@/lib/auth/require-shop-access";
import { getServiceRoleClient } from "@/lib/supabase/admin";
import {
  calculateMultiDocumentOrderPrice,
  calculateOrderPrice,
} from "@/lib/pricing/calculate";
import { orderDocumentItemSchema, printOptionsSchema } from "@/lib/validations/payment";

const calculatePriceRequestSchema = z.object({
  shopId: z.string().uuid(),
  documentId: z.string().uuid(),
  printOptions: printOptionsSchema,
  documents: z.array(orderDocumentItemSchema).min(1).max(20).optional(),
});

export async function POST(req: NextRequest) {
  const user = await getAuthenticatedUser(req);
  if (!user) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }

  const body = await req.json().catch(() => null);
  const parsed = calculatePriceRequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid pricing input", details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const supabase = getServiceRoleClient();
  const requestedDocIds = parsed.data.documents?.length
    ? parsed.data.documents.map((d) => d.documentId)
    : [parsed.data.documentId];

  const { data: docOwnerRows } = await supabase
    .from("documents")
    .select("id, uploaded_by")
    .in("id", requestedDocIds);

  const hasForeignDoc = (docOwnerRows ?? []).some(
    (row: { uploaded_by?: string | null }) => row.uploaded_by && row.uploaded_by !== user.id
  );
  if (hasForeignDoc) {
    const access = await requireShopPermission(req, parsed.data.shopId, "orders:view");
    if (!access.ok) {
      return NextResponse.json({ error: "Unauthorized document access" }, { status: 403 });
    }
  }

  try {
    if (parsed.data.documents && parsed.data.documents.length > 0) {
      const multiBreakdown = await calculateMultiDocumentOrderPrice(
        parsed.data.shopId,
        parsed.data.documents.map((docItem) => ({
          documentId: docItem.documentId,
          printOptions: docItem.printOptions ?? parsed.data.printOptions,
        }))
      );
      return NextResponse.json(multiBreakdown);
    }

    const priceBreakdown = await calculateOrderPrice(
      parsed.data.shopId,
      parsed.data.documentId,
      parsed.data.printOptions
    );

    return NextResponse.json(priceBreakdown);
  } catch (err: any) {
    return NextResponse.json({ error: err.message || "Failed to calculate price" }, { status: 400 });
  }
}
