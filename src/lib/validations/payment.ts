import { z } from "zod";

/**
 * Normalizes optional webhook secrets so empty strings, whitespace-only
 * strings, `undefined`, and `null` all become `null`. Non-empty secrets are
 * validated without an arbitrary minimum length because Razorpay merchants
 * choose their own webhook secret phrase in the Razorpay Dashboard.
 */
export const optionalWebhookSecretSchema = z.preprocess(
  (val) => {
    if (val === undefined || val === null) return null;
    if (typeof val !== "string") return val;
    const trimmed = val.trim();
    return trimmed === "" ? null : trimmed;
  },
  z.union([
    z.null(),
    z
      .string()
      .max(255, "Webhook secret cannot exceed 255 characters")
      .refine(
        (val) => !/[\s\x00-\x1F]/.test(val),
        "Webhook secret cannot contain spaces or line breaks"
      ),
  ])
);

export const connectRazorpaySchema = z
  .object({
    merchantName: z
      .string()
      .trim()
      .min(2, "Business name must be at least 2 characters")
      .max(120, "Business name cannot exceed 120 characters"),
    mode: z.enum(["test", "live"]).optional(),
    keyId: z
      .string()
      .trim()
      .regex(
        /^rzp_(live|test)_[A-Za-z0-9]{6,}$/,
        "Enter a valid Razorpay Key ID starting with rzp_test_ or rzp_live_"
      ),
    keySecret: z
      .string()
      .trim()
      .min(10, "Razorpay Key Secret looks too short")
      .max(128, "Razorpay Key Secret is too long")
      .refine((val) => !/\s/.test(val), "Razorpay Key Secret cannot contain spaces"),
    webhookSecret: optionalWebhookSecretSchema,
    clearWebhookSecret: z.boolean().optional().default(false),
  })
  .superRefine((data, ctx) => {
    if (data.mode === "test" && !data.keyId.startsWith("rzp_test_")) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["keyId"],
        message: "Test Mode requires a Key ID starting with rzp_test_.",
      });
    }
    if (data.mode === "live" && !data.keyId.startsWith("rzp_live_")) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["keyId"],
        message: "Live Mode requires a Key ID starting with rzp_live_.",
      });
    }
  });

export const updateWebhookSecretSchema = z.object({
  action: z.enum(["disable", "enable", "disconnect"]).optional(),
  webhookSecret: optionalWebhookSecretSchema,
  clearWebhookSecret: z.boolean().optional().default(false),
});

export type ConnectRazorpayInput = z.infer<typeof connectRazorpaySchema>;

export const SPIRAL_COLORS = [
  "Black",
  "White",
  "Blue",
  "Red",
  "Green",
  "Transparent",
] as const;

export type SpiralColorOption = (typeof SPIRAL_COLORS)[number];

export const PAPER_THICKNESS_OPTIONS = [
  "70 GSM",
  "75 GSM",
  "80 GSM",
  "100 GSM",
] as const;

export type PaperThicknessOption = (typeof PAPER_THICKNESS_OPTIONS)[number];

export const pageRangeTupleSchema = z.object({
  start: z.number().int().min(1),
  end: z.number().int().min(1),
});

export const printOptionsSchema = z.object({
  color: z.enum(["color", "bw"]),
  sides: z.enum(["single", "double"]),
  copies: z.number().int().min(1).max(500),
  pageRangeStart: z.number().int().min(1).optional(),
  pageRangeEnd: z.number().int().min(1).optional(),
  pageRangeText: z.string().trim().max(120).optional(),
  pageRanges: z.array(pageRangeTupleSchema).max(25).optional(),
  paperSize: z.enum(["A4", "A3"]).default("A4"),
  paperQuality: z.enum(["Standard", "High", "Premium", "Glossy"]).optional().default("Standard"),
  paperThickness: z.enum(PAPER_THICKNESS_OPTIONS).optional(),
  orientation: z.enum(["portrait", "landscape"]).optional().default("portrait"),
  binding: z.enum(["none", "staple", "spiral", "soft", "hard", "hardbound"]).default("none"),
  spiralBinding: z.boolean().optional().default(false),
  spiralColor: z.enum(SPIRAL_COLORS).optional(),
  bindingSubtype: z.string().trim().max(60).optional(),
  bindingQuantity: z.number().int().min(1).max(500).optional(),
  lamination: z.boolean().default(false),
  laminationSize: z.enum(["A4", "A3"]).optional(),
  laminationQuantity: z.number().int().min(1).max(1000).optional(),
  transparentCover: z.boolean().optional().default(false),
  transparentCoverQuantity: z.number().int().min(1).max(500).optional(),
  pageNumbering: z.boolean().optional().default(false),
  passportPhoto: z.boolean().optional().default(false),
  passportPhotoOnly: z.boolean().optional().default(false),
  passportPhotoSize: z.string().trim().max(40).optional(),
  passportPhotoFinish: z.enum(["Glossy", "Matte"]).optional(),
  passportPhotoDocumentId: z.string().uuid().optional(),
  passportPhotoFileName: z.string().trim().max(200).optional(),
  passportPhotoPackageIndex: z.number().int().min(0).max(10).optional(),
  passportPhotoPackageLabel: z.string().trim().max(60).optional(),
  passportPhotoQuantity: z.number().int().min(1).max(100).optional(),
  urgent: z.boolean().optional().default(false),
  highQuality: z.boolean().optional().default(false),
  autoBothSides: z.boolean().optional().default(false),
  specialInstructions: z.string().max(500).optional(),
});

export type PrintOptionsInput = z.infer<typeof printOptionsSchema>;
export type BindingOption = PrintOptionsInput["binding"];
export type PaperSizeOption = PrintOptionsInput["paperSize"];

export function parsePageRangeExpression(
  raw: string,
  maxPages: number
): {
  totalPages?: number;
  ranges?: Array<{ start: number; end: number }>;
  start?: number;
  end?: number;
  error?: string;
} {
  const trimmed = raw.trim();
  if (!trimmed) return {};
  const parts = trimmed
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return {};

  const selectedPages = new Set<number>();
  const ranges: Array<{ start: number; end: number }> = [];

  for (const part of parts) {
    const single = part.match(/^(\d+)$/);
    if (single) {
      const p = Number.parseInt(single[1], 10);
      if (p < 1 || p > maxPages) {
        return { error: `Page ${p} must be between 1 and ${maxPages}` };
      }
      selectedPages.add(p);
      ranges.push({ start: p, end: p });
      continue;
    }

    const range = part.match(/^(\d+)\s*-\s*(\d+)$/);
    if (!range) {
      return { error: "Use formats like 1-5, 3, or 1-3, 7-10" };
    }
    const start = Number.parseInt(range[1], 10);
    const end = Number.parseInt(range[2], 10);
    if (start < 1 || end < start || end > maxPages) {
      return { error: `Range ${part} must be within 1-${maxPages}` };
    }
    for (let i = start; i <= end; i++) {
      selectedPages.add(i);
    }
    ranges.push({ start, end });
  }

  return {
    totalPages: selectedPages.size,
    ranges,
    start: ranges[0]?.start,
    end: ranges.length === 1 ? ranges[0]?.end : undefined,
  };
}

export function normalizeBinding(raw: string | null | undefined): BindingOption {
  const val = (raw || "").trim().toLowerCase();
  if (val === "staple" || val === "stapled") return "staple";
  if (val === "spiral" || val === "spiral binding" || val === "comb binding") return "spiral";
  if (val === "soft" || val === "soft binding" || val === "softcover") return "soft";
  if (val === "hard" || val === "hard binding" || val === "hardbound" || val === "hardcover") return "hardbound";
  return "none";
}

export function normalizePaperSize(raw: string | null | undefined): PaperSizeOption {
  const val = (raw || "").trim();
  if (val === "A3" || val === "a3") return "A3";
  return "A4";
}

export function formatBindingLabel(binding: BindingOption): string {
  switch (binding) {
    case "staple":
      return "Stapled";
    case "spiral":
      return "Spiral Binding";
    case "soft":
      return "Soft Binding";
    case "hard":
    case "hardbound":
      return "Hard Binding";
    default:
      return "No Binding";
  }
}

export const orderDocumentItemSchema = z.object({
  documentId: z.string().uuid(),
  printOptions: printOptionsSchema.optional(),
});

export const createOrderSchema = z.object({
  shopId: z.string().uuid(),
  documentId: z.string().uuid(),
  clientRequestId: z.string().trim().min(1).max(128).optional(),
  printOptions: printOptionsSchema,
  documents: z.array(orderDocumentItemSchema).min(1).max(20).optional(),
});

export type CreateOrderInput = z.infer<typeof createOrderSchema>;

export const verifyPaymentSchema = z.object({
  orderId: z.string().uuid(), // our internal order id
  razorpayOrderId: z.string(),
  razorpayPaymentId: z.string(),
  razorpaySignature: z.string(),
});

export type VerifyPaymentInput = z.infer<typeof verifyPaymentSchema>;
