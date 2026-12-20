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
  webhookSecret: optionalWebhookSecretSchema,
  clearWebhookSecret: z.boolean().optional().default(false),
});

export type ConnectRazorpayInput = z.infer<typeof connectRazorpaySchema>;

export const printOptionsSchema = z.object({
  color: z.enum(["color", "bw"]),
  sides: z.enum(["single", "double"]),
  copies: z.number().int().min(1).max(500),
  pageRangeStart: z.number().int().min(1).optional(),
  pageRangeEnd: z.number().int().min(1).optional(),
  paperSize: z.enum(["A4", "A3", "letter"]).default("A4"),
  paperQuality: z.enum(["Standard", "Premium", "Glossy"]).optional().default("Standard"),
  orientation: z.enum(["portrait", "landscape"]).optional().default("portrait"),
  binding: z.enum(["none", "staple", "spiral", "hardbound"]).default("none"),
  lamination: z.boolean().default(false),
  urgent: z.boolean().default(false),
  highQuality: z.boolean().optional().default(false),
  autoBothSides: z.boolean().optional().default(false),
  pageNumbering: z.boolean().optional().default(false),
  specialInstructions: z.string().max(500).optional(),
});

export type PrintOptionsInput = z.infer<typeof printOptionsSchema>;
export type BindingOption = PrintOptionsInput["binding"];
export type PaperSizeOption = PrintOptionsInput["paperSize"];

export function normalizeBinding(raw: string | null | undefined): BindingOption {
  const val = (raw || "").trim().toLowerCase();
  if (val === "staple" || val === "stapled") return "staple";
  if (val === "spiral" || val === "spiral binding" || val === "comb binding") return "spiral";
  if (val === "hardbound" || val === "hardcover") return "hardbound";
  return "none";
}

export function normalizePaperSize(raw: string | null | undefined): PaperSizeOption {
  const val = (raw || "").trim();
  if (val === "A3" || val === "a3") return "A3";
  if (val.toLowerCase() === "letter") return "letter";
  return "A4";
}

export function formatBindingLabel(binding: BindingOption): string {
  switch (binding) {
    case "staple":
      return "Stapled";
    case "spiral":
      return "Spiral Binding";
    case "hardbound":
      return "Hardbound";
    default:
      return "None (Loose Sheets)";
  }
}

export const createOrderSchema = z.object({
  shopId: z.string().uuid(),
  documentId: z.string().uuid(),
  clientRequestId: z.string().optional(),
  printOptions: printOptionsSchema,
});

export type CreateOrderInput = z.infer<typeof createOrderSchema>;

export const verifyPaymentSchema = z.object({
  orderId: z.string().uuid(), // our internal order id
  razorpayOrderId: z.string(),
  razorpayPaymentId: z.string(),
  razorpaySignature: z.string(),
});

export type VerifyPaymentInput = z.infer<typeof verifyPaymentSchema>;
