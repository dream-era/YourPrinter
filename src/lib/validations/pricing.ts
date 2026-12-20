import { z } from "zod";

const moneyStringSchema = z
  .string()
  .trim()
  .max(12, "Value is too long")
  .regex(/^\d+(\.\d{1,2})?$/, "Must be a valid non-negative amount (e.g. 1.50)")
  .refine((val) => {
    const num = Number(val);
    return Number.isFinite(num) && num >= 0 && num <= 100000;
  }, "Amount must be between 0 and 100000");

const percentStringSchema = z
  .string()
  .trim()
  .max(8, "Value is too long")
  .regex(/^\d+(\.\d{1,2})?$/, "Must be a valid percentage")
  .refine((val) => {
    const num = Number(val);
    return Number.isFinite(num) && num >= 0 && num <= 100;
  }, "Percentage must be between 0 and 100");

const urgentPercentStringSchema = z
  .string()
  .trim()
  .max(8, "Value is too long")
  .regex(/^\d+(\.\d{1,2})?$/, "Must be a valid urgent surcharge percentage")
  .refine((val) => {
    const num = Number(val);
    return Number.isFinite(num) && num >= 0 && num <= 200;
  }, "Urgent surcharge must be between 0% and 200%");

const intStringSchema = z
  .string()
  .trim()
  .max(8, "Value is too long")
  .regex(/^\d+$/, "Must be a non-negative whole number");

const printTierSchema = z
  .object({
    a4_single: moneyStringSchema,
    a4_double: moneyStringSchema,
    a3_single: moneyStringSchema,
    a3_double: moneyStringSchema,
    a5_single: moneyStringSchema,
    a5_double: moneyStringSchema,
    legal_single: moneyStringSchema,
    legal_double: moneyStringSchema,
    letter_single: moneyStringSchema,
    letter_double: moneyStringSchema,
  })
  .strict();

export const pricingConfigSchema = z
  .object({
    print: z
      .object({
        bw: printTierSchema,
        color: printTierSchema,
      })
      .strict(),
    xerox: z
      .object({
        a4_bw_single: moneyStringSchema,
        a4_bw_double: moneyStringSchema,
        a4_color_single: moneyStringSchema,
        a4_color_double: moneyStringSchema,
        a3_bw_single: moneyStringSchema,
        a3_bw_double: moneyStringSchema,
        a3_color_single: moneyStringSchema,
        a3_color_double: moneyStringSchema,
      })
      .strict(),
    binding: z
      .object({
        spiral: moneyStringSchema,
        soft: moneyStringSchema,
        hard: moneyStringSchema,
        comb: moneyStringSchema,
        thermal: moneyStringSchema,
      })
      .strict(),
    lamination: z
      .object({
        id: moneyStringSchema,
        a5: moneyStringSchema,
        a4: moneyStringSchema,
        a3: moneyStringSchema,
      })
      .strict(),
    photo: z
      .object({
        passport: moneyStringSchema,
        p4x6: moneyStringSchema,
        p5x7: moneyStringSchema,
        p6x8: moneyStringSchema,
        a4: moneyStringSchema,
      })
      .strict(),
    scanning: z
      .object({
        a4: moneyStringSchema,
        a3: moneyStringSchema,
        email: moneyStringSchema,
        usb: moneyStringSchema,
      })
      .strict(),
    extra: z
      .object({
        stapling: moneyStringSchema,
        clip: moneyStringSchema,
        folder: moneyStringSchema,
        transparent: moneyStringSchema,
        plastic: moneyStringSchema,
        hole: moneyStringSchema,
        file: moneyStringSchema,
      })
      .strict(),
    student: z
      .object({
        enabled: z.boolean(),
        percent: percentStringSchema,
        minOrder: moneyStringSchema,
      })
      .strict(),
    urgent: z
      .object({
        enabled: z.boolean(),
        charge: urgentPercentStringSchema,
        note: z.string().trim().max(500, "Internal note must be 500 characters or fewer").optional().default(""),
      })
      .strict(),
    paper: z
      .object({
        g70: moneyStringSchema,
        g75: moneyStringSchema,
        g80: moneyStringSchema,
        g100: moneyStringSchema,
        g120: moneyStringSchema,
        glossy: moneyStringSchema,
      })
      .strict(),
    rules: z
      .object({
        minOrder: moneyStringSchema,
        maxFile: intStringSchema,
        maxPages: intStringSchema,
        acceptColor: z.boolean(),
        acceptBinding: z.boolean(),
        acceptLam: z.boolean(),
      })
      .strict(),
  })
  .strict();

export type PricingConfig = z.infer<typeof pricingConfigSchema>;
export type PublicPricingConfig = Omit<PricingConfig, "urgent"> & {
  urgent: Omit<PricingConfig["urgent"], "note">;
};

export interface PricingDbRow {
  color_rate_paise: number;
  bw_rate_paise: number;
  staple_rate_paise: number;
  spiral_binding_rate_paise: number;
  hardbound_rate_paise: number;
  lamination_rate_paise: number;
  urgent_fee_percent: number;
  config?: unknown;
}

export const DEFAULT_PRICING_CONFIG: PricingConfig = {
  print: {
    bw: {
      a4_single: "1.00",
      a4_double: "1.50",
      a3_single: "2.00",
      a3_double: "3.00",
      a5_single: "0.50",
      a5_double: "0.75",
      legal_single: "2.00",
      legal_double: "3.00",
      letter_single: "1.50",
      letter_double: "2.25",
    },
    color: {
      a4_single: "5.00",
      a4_double: "10.00",
      a3_single: "20.00",
      a3_double: "30.00",
      a5_single: "5.00",
      a5_double: "7.50",
      legal_single: "20.00",
      legal_double: "30.00",
      letter_single: "15.00",
      letter_double: "22.50",
    },
  },
  xerox: {
    a4_bw_single: "1.50",
    a4_bw_double: "2.00",
    a4_color_single: "8.00",
    a4_color_double: "12.00",
    a3_bw_single: "3.00",
    a3_bw_double: "4.00",
    a3_color_single: "15.00",
    a3_color_double: "20.00",
  },
  binding: {
    spiral: "30.00",
    soft: "30.00",
    hard: "150.00",
    comb: "25.00",
    thermal: "40.00",
  },
  lamination: {
    id: "10.00",
    a5: "15.00",
    a4: "10.00",
    a3: "30.00",
  },
  photo: {
    passport: "10.00",
    p4x6: "15.00",
    p5x7: "20.00",
    p6x8: "25.00",
    a4: "30.00",
  },
  scanning: {
    a4: "2.00",
    a3: "3.00",
    email: "5.00",
    usb: "5.00",
  },
  extra: {
    stapling: "0.00",
    clip: "1.00",
    folder: "10.00",
    transparent: "5.00",
    plastic: "10.00",
    hole: "2.00",
    file: "15.00",
  },
  student: {
    enabled: true,
    percent: "10",
    minOrder: "50.00",
  },
  urgent: {
    enabled: true,
    charge: "20",
    note: "Applied to all urgent print orders.",
  },
  paper: {
    g70: "0.00",
    g75: "0.50",
    g80: "1.00",
    g100: "2.00",
    g120: "3.00",
    glossy: "5.00",
  },
  rules: {
    minOrder: "10.00",
    maxFile: "50",
    maxPages: "500",
    acceptColor: true,
    acceptBinding: true,
    acceptLam: true,
  },
};

function paiseToRupeesString(paise: number | null | undefined, fallback: string): string {
  if (typeof paise !== "number" || !Number.isFinite(paise) || paise < 0) {
    return fallback;
  }
  return (paise / 100).toFixed(2);
}

export function rupeesToPaise(value: string | undefined): number {
  const parsed = Number.parseFloat(value || "0");
  if (!Number.isFinite(parsed) || parsed < 0) return 0;
  return Math.round(parsed * 100);
}

export function normalizeUrgentFeePercent(enabled: boolean, charge: string | undefined): number {
  if (!enabled) return 0;
  const parsed = Number.parseFloat(charge || "0");
  if (!Number.isFinite(parsed) || parsed < 0) return 0;
  return Math.min(200, Math.round(parsed));
}

export function mapConfigToScalarColumns(config: PricingConfig) {
  return {
    bwRatePaise: rupeesToPaise(config.print.bw.a4_single),
    colorRatePaise: rupeesToPaise(config.print.color.a4_single),
    stapleRatePaise: rupeesToPaise(config.extra.stapling),
    spiralBindingRatePaise: rupeesToPaise(config.binding.spiral),
    hardboundRatePaise: rupeesToPaise(config.binding.hard),
    laminationRatePaise: rupeesToPaise(config.lamination.a4),
    urgentFeePercent: normalizeUrgentFeePercent(config.urgent.enabled, config.urgent.charge),
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function hydratePricingConfig(row: Partial<PricingDbRow> | null | undefined): PricingConfig {
  const rawConfig = isPlainObject(row?.config) ? row.config : {};

  const merged: PricingConfig = {
    print: {
      bw: {
        ...DEFAULT_PRICING_CONFIG.print.bw,
        ...(isPlainObject(rawConfig.print) && isPlainObject(rawConfig.print.bw)
          ? (rawConfig.print.bw as Partial<PricingConfig["print"]["bw"]>)
          : {}),
      },
      color: {
        ...DEFAULT_PRICING_CONFIG.print.color,
        ...(isPlainObject(rawConfig.print) && isPlainObject(rawConfig.print.color)
          ? (rawConfig.print.color as Partial<PricingConfig["print"]["color"]>)
          : {}),
      },
    },
    xerox: {
      ...DEFAULT_PRICING_CONFIG.xerox,
      ...(isPlainObject(rawConfig.xerox) ? (rawConfig.xerox as Partial<PricingConfig["xerox"]>) : {}),
    },
    binding: {
      ...DEFAULT_PRICING_CONFIG.binding,
      ...(isPlainObject(rawConfig.binding) ? (rawConfig.binding as Partial<PricingConfig["binding"]>) : {}),
    },
    lamination: {
      ...DEFAULT_PRICING_CONFIG.lamination,
      ...(isPlainObject(rawConfig.lamination)
        ? (rawConfig.lamination as Partial<PricingConfig["lamination"]>)
        : {}),
    },
    photo: {
      ...DEFAULT_PRICING_CONFIG.photo,
      ...(isPlainObject(rawConfig.photo) ? (rawConfig.photo as Partial<PricingConfig["photo"]>) : {}),
    },
    scanning: {
      ...DEFAULT_PRICING_CONFIG.scanning,
      ...(isPlainObject(rawConfig.scanning) ? (rawConfig.scanning as Partial<PricingConfig["scanning"]>) : {}),
    },
    extra: {
      ...DEFAULT_PRICING_CONFIG.extra,
      ...(isPlainObject(rawConfig.extra) ? (rawConfig.extra as Partial<PricingConfig["extra"]>) : {}),
    },
    student: {
      ...DEFAULT_PRICING_CONFIG.student,
      ...(isPlainObject(rawConfig.student) ? (rawConfig.student as Partial<PricingConfig["student"]>) : {}),
    },
    urgent: {
      ...DEFAULT_PRICING_CONFIG.urgent,
      ...(isPlainObject(rawConfig.urgent) ? (rawConfig.urgent as Partial<PricingConfig["urgent"]>) : {}),
    },
    paper: {
      ...DEFAULT_PRICING_CONFIG.paper,
      ...(isPlainObject(rawConfig.paper) ? (rawConfig.paper as Partial<PricingConfig["paper"]>) : {}),
    },
    rules: {
      ...DEFAULT_PRICING_CONFIG.rules,
      ...(isPlainObject(rawConfig.rules) ? (rawConfig.rules as Partial<PricingConfig["rules"]>) : {}),
    },
  };

  // Authoritative scalar columns always govern checkout calculation.
  if (typeof row?.bw_rate_paise === "number") {
    merged.print.bw.a4_single = paiseToRupeesString(row.bw_rate_paise, merged.print.bw.a4_single);
  }
  if (typeof row?.color_rate_paise === "number") {
    merged.print.color.a4_single = paiseToRupeesString(row.color_rate_paise, merged.print.color.a4_single);
  }
  if (typeof row?.staple_rate_paise === "number") {
    merged.extra.stapling = paiseToRupeesString(row.staple_rate_paise, merged.extra.stapling);
  }
  if (typeof row?.spiral_binding_rate_paise === "number") {
    merged.binding.spiral = paiseToRupeesString(row.spiral_binding_rate_paise, merged.binding.spiral);
  }
  if (typeof row?.hardbound_rate_paise === "number") {
    merged.binding.hard = paiseToRupeesString(row.hardbound_rate_paise, merged.binding.hard);
  }
  if (typeof row?.lamination_rate_paise === "number") {
    merged.lamination.a4 = paiseToRupeesString(row.lamination_rate_paise, merged.lamination.a4);
  }
  if (typeof row?.urgent_fee_percent === "number") {
    if (row.urgent_fee_percent <= 0) {
      merged.urgent.enabled = false;
    } else {
      merged.urgent.enabled = true;
      merged.urgent.charge = String(row.urgent_fee_percent);
    }
  }

  return merged;
}

export function sanitizePublicPricingConfig(rawConfig: unknown): PublicPricingConfig | null {
  if (!isPlainObject(rawConfig) || Object.keys(rawConfig).length === 0) {
    return null;
  }

  const hydrated = hydratePricingConfig({ config: rawConfig });
  const parsed = pricingConfigSchema.safeParse(hydrated);
  if (!parsed.success) {
    return null;
  }

  const { urgent, ...rest } = parsed.data;
  return {
    ...rest,
    urgent: {
      enabled: urgent.enabled,
      charge: urgent.charge,
    },
  };
}

export function sanitizePublicPricingRow(row: PricingDbRow) {
  const { config, ...scalarColumns } = row;
  const publicConfig = sanitizePublicPricingConfig(config);
  return {
    ...scalarColumns,
    ...(publicConfig ? { config: publicConfig } : {}),
  };
}
