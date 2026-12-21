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

export const softHardBindingTypesSchema = z
  .array(z.string().trim().min(1).max(60))
  .max(10)
  .default([]);

export const passportPackageSchema = z
  .object({
    label: z.string().trim().min(1, "Package label is required").max(60),
    count: z.number().int().min(1).max(200),
    price: moneyStringSchema,
  })
  .strict();

export const shopServicesSchema = z
  .object({
    standard: z
      .object({
        bw: z.boolean().default(true),
        color: z.boolean().default(true),
        singleSide: z.boolean().default(true),
        doubleSide: z.boolean().default(true),
        a4: z.boolean().default(true),
        a3: z.boolean().default(false),
        standardQuality: z.boolean().default(true),
        highQuality: z.boolean().default(true),
        portrait: z.boolean().default(true),
        landscape: z.boolean().default(true),
      })
      .strict(),
    binding: z
      .object({
        spiral: z
          .object({
            enabled: z.boolean().default(false),
            plasticEnabled: z.boolean().default(true),
            plasticPrice: moneyStringSchema.default("30.00"),
            metalEnabled: z.boolean().default(false),
            metalPrice: moneyStringSchema.default("50.00"),
          })
          .strict(),
        soft: z
          .object({
            enabled: z.boolean().default(false),
            types: softHardBindingTypesSchema,
            price: moneyStringSchema.default("30.00"),
          })
          .strict(),
        hard: z
          .object({
            enabled: z.boolean().default(false),
            types: softHardBindingTypesSchema,
            price: moneyStringSchema.default("150.00"),
          })
          .strict(),
      })
      .strict(),
    additional: z
      .object({
        lamination: z
          .object({
            enabled: z.boolean().default(false),
            a4Enabled: z.boolean().default(true),
            a4Price: moneyStringSchema.default("10.00"),
            a3Enabled: z.boolean().default(false),
            a3Price: moneyStringSchema.default("20.00"),
          })
          .strict(),
        passportPhoto: z
          .object({
            enabled: z.boolean().default(true),
            dimensions: z
              .array(z.string().trim().min(1).max(40))
              .min(1, "At least one photo size is required")
              .max(10)
              .default(["35 × 45 mm", "2 × 2 inch"]),
            glossyEnabled: z.boolean().default(true),
            matteEnabled: z.boolean().default(true),
            packages: z
              .array(passportPackageSchema)
              .min(1, "At least one passport photo package is required")
              .max(10),
          })
          .strict(),
        transparentCover: z
          .object({
            enabled: z.boolean().default(false),
            price: moneyStringSchema.default("5.00"),
          })
          .strict(),
        pageNumbering: z
          .object({
            enabled: z.boolean().default(false),
            pricingMode: z.enum(["per_document", "per_page"]).default("per_document"),
            price: moneyStringSchema.default("0.00"),
          })
          .strict(),
      })
      .strict(),
    extras: z
      .object({
        urgent: z
          .object({
            enabled: z.boolean().default(false),
            mode: z.enum(["percent", "fixed"]).default("percent"),
            percent: urgentPercentStringSchema.default("20"),
            fixedPrice: moneyStringSchema.default("20.00"),
          })
          .strict(),
        highQuality: z
          .object({
            enabled: z.boolean().default(false),
            price: moneyStringSchema.default("0.00"),
          })
          .strict(),
      })
      .strict(),
  })
  .strict();

export type ShopServicesConfig = z.infer<typeof shopServicesSchema>;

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
    services: shopServicesSchema.optional(),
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
  const spiralRupees =
    config.services?.binding.spiral.enabled
      ? config.services.binding.spiral.plasticEnabled
        ? config.services.binding.spiral.plasticPrice
        : config.services.binding.spiral.metalPrice
      : config.binding.spiral;
  const hardRupees =
    config.services?.binding.hard.enabled
      ? config.services.binding.hard.price
      : config.binding.hard;
  const lamRupees =
    config.services?.additional.lamination.enabled
      ? config.services.additional.lamination.a4Price
      : config.lamination.a4;

  const urgentEnabled = config.services ? config.services.extras.urgent.enabled : config.urgent.enabled;
  const urgentPercentStr = config.services
    ? config.services.extras.urgent.mode === "percent"
      ? config.services.extras.urgent.percent
      : "0"
    : config.urgent.charge;

  return {
    bwRatePaise: rupeesToPaise(config.print.bw.a4_single),
    colorRatePaise: rupeesToPaise(config.print.color.a4_single),
    stapleRatePaise: rupeesToPaise(config.extra.stapling),
    spiralBindingRatePaise: rupeesToPaise(spiralRupees),
    hardboundRatePaise: rupeesToPaise(hardRupees),
    laminationRatePaise: rupeesToPaise(lamRupees),
    urgentFeePercent: normalizeUrgentFeePercent(urgentEnabled, urgentPercentStr),
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function buildDefaultShopServicesConfig(
  hydrated: PricingConfig = DEFAULT_PRICING_CONFIG,
  row?: Partial<PricingDbRow> | null
): ShopServicesConfig {
  const acceptColor = hydrated.rules.acceptColor !== false;
  const acceptBinding = hydrated.rules.acceptBinding !== false;
  const acceptLam = hydrated.rules.acceptLam !== false;
  const spiralRate = row?.spiral_binding_rate_paise ?? rupeesToPaise(hydrated.binding.spiral);
  const hardRate = row?.hardbound_rate_paise ?? rupeesToPaise(hydrated.binding.hard);
  const lamRate = row?.lamination_rate_paise ?? rupeesToPaise(hydrated.lamination.a4);
  const urgentPct = row?.urgent_fee_percent ?? normalizeUrgentFeePercent(hydrated.urgent.enabled, hydrated.urgent.charge);

  return {
    standard: {
      bw: true,
      color: acceptColor,
      singleSide: true,
      doubleSide: true,
      a4: true,
      a3: true,
      standardQuality: true,
      highQuality: true,
      portrait: true,
      landscape: true,
    },
    binding: {
      spiral: {
        enabled: acceptBinding && spiralRate > 0,
        plasticEnabled: true,
        plasticPrice: paiseToRupeesString(spiralRate, hydrated.binding.spiral),
        metalEnabled: false,
        metalPrice: "50.00",
      },
      soft: {
        enabled: false,
        types: ["Standard Soft Cover", "Tape Bound"],
        price: hydrated.binding.soft,
      },
      hard: {
        enabled: acceptBinding && hardRate > 0,
        types: ["Standard Hardcover", "Thesis Embossed"],
        price: paiseToRupeesString(hardRate, hydrated.binding.hard),
      },
    },
    additional: {
      lamination: {
        enabled: acceptLam && lamRate > 0,
        a4Enabled: true,
        a4Price: paiseToRupeesString(lamRate, hydrated.lamination.a4),
        a3Enabled: true,
        a3Price: hydrated.lamination.a3,
      },
      passportPhoto: {
        enabled: Number(hydrated.photo.passport || "0") > 0,
        dimensions: ["35 × 45 mm", "2 × 2 inch"],
        glossyEnabled: true,
        matteEnabled: true,
        packages: [
          { label: "4 Photos", count: 4, price: paiseToRupeesString(rupeesToPaise(hydrated.photo.passport), "30.00") },
          { label: "8 Photos", count: 8, price: "50.00" },
          { label: "16 Photos", count: 16, price: "80.00" },
          { label: "32 Photos", count: 32, price: "140.00" },
        ],
      },
      transparentCover: {
        enabled: false,
        price: hydrated.extra.transparent,
      },
      pageNumbering: {
        enabled: true,
        pricingMode: "per_document",
        price: "0.00",
      },
    },
    extras: {
      urgent: {
        enabled: urgentPct > 0,
        mode: "percent",
        percent: String(urgentPct > 0 ? urgentPct : hydrated.urgent.charge || "20"),
        fixedPrice: "20.00",
      },
      highQuality: {
        enabled: false,
        price: "0.00",
      },
    },
  };
}

export function hasExplicitShopServicesConfig(row: Partial<PricingDbRow> | null | undefined): boolean {
  const rawConfig = isPlainObject(row?.config) ? row.config : null;
  return Boolean(rawConfig && isPlainObject(rawConfig.services));
}

export function hydrateShopServices(row: Partial<PricingDbRow> | null | undefined): ShopServicesConfig {
  const hydrated = hydratePricingConfig(row);
  const defaults = buildDefaultShopServicesConfig(hydrated, row);
  const rawConfig = isPlainObject(row?.config) ? row.config : {};
  const rawServices = isPlainObject(rawConfig.services) ? rawConfig.services : null;
  if (!rawServices) {
    return defaults;
  }

  const s = rawServices as Partial<ShopServicesConfig>;
  const merged: ShopServicesConfig = {
    standard: {
      ...defaults.standard,
      ...(isPlainObject(s.standard) ? s.standard : {}),
    },
    binding: {
      spiral: {
        ...defaults.binding.spiral,
        ...(isPlainObject(s.binding) && isPlainObject(s.binding.spiral) ? s.binding.spiral : {}),
      },
      soft: {
        ...defaults.binding.soft,
        ...(isPlainObject(s.binding) && isPlainObject(s.binding.soft) ? s.binding.soft : {}),
      },
      hard: {
        ...defaults.binding.hard,
        ...(isPlainObject(s.binding) && isPlainObject(s.binding.hard) ? s.binding.hard : {}),
      },
    },
    additional: {
      lamination: {
        ...defaults.additional.lamination,
        ...(isPlainObject(s.additional) && isPlainObject(s.additional.lamination) ? s.additional.lamination : {}),
      },
      passportPhoto: {
        ...defaults.additional.passportPhoto,
        ...(isPlainObject(s.additional) && isPlainObject(s.additional.passportPhoto) ? s.additional.passportPhoto : {}),
      },
      transparentCover: {
        ...defaults.additional.transparentCover,
        ...(isPlainObject(s.additional) && isPlainObject(s.additional.transparentCover) ? s.additional.transparentCover : {}),
      },
      pageNumbering: {
        ...defaults.additional.pageNumbering,
        ...(isPlainObject(s.additional) && isPlainObject(s.additional.pageNumbering) ? s.additional.pageNumbering : {}),
      },
    },
    extras: {
      urgent: {
        ...defaults.extras.urgent,
        ...(isPlainObject(s.extras) && isPlainObject(s.extras.urgent) ? s.extras.urgent : {}),
      },
      highQuality: {
        ...defaults.extras.highQuality,
        ...(isPlainObject(s.extras) && isPlainObject(s.extras.highQuality) ? s.extras.highQuality : {}),
      },
    },
  };

  const parsed = shopServicesSchema.safeParse(merged);
  return parsed.success ? parsed.data : defaults;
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
    ...(isPlainObject(rawConfig.services)
      ? { services: rawConfig.services as PricingConfig["services"] }
      : {}),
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
  const services = hydrateShopServices(row);
  return {
    ...scalarColumns,
    ...(publicConfig ? { config: publicConfig } : {}),
    services,
  };
}
