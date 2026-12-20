import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getAuthenticatedUser } from "@/lib/auth/get-authenticated-user";
import { calculateOrderPrice } from "@/lib/pricing/calculate";
import { printOptionsSchema } from "@/lib/validations/payment";

const calculatePriceRequestSchema = z.object({
  shopId: z.string().uuid(),
  documentId: z.string().uuid(),
  printOptions: printOptionsSchema,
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

  try {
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
