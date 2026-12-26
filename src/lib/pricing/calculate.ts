/**
 * lib/pricing/calculate.ts
 *
 * Server-side price computation. The client sends print options and a
 * documentId only — never a price. This function is the single source of
 * truth for what an order costs, computed from the shop's own pricing
 * config table plus the actual page count read from document metadata.
 */

import { getServiceRoleClient } from "@/lib/supabase/admin";
import {
  parsePageRangeExpression,
  type CreateOrderInput,
} from "@/lib/validations/payment";
import {
  hasExplicitShopServicesConfig,
  hydratePricingConfig,
  hydrateShopServices,
  rupeesToPaise,
  type PricingDbRow,
} from "@/lib/validations/pricing";
import { PLATFORM_FEE_PERCENTAGE } from "@/lib/policies/constants";

export function calculatePlatformFeePaise(subtotalPaise: number): number {
  if (!Number.isFinite(subtotalPaise) || subtotalPaise <= 0) return 0;
  return Math.round((subtotalPaise * PLATFORM_FEE_PERCENTAGE) / 100);
}

export interface PriceLineItem {
  key: string;
  label: string;
  detail?: string;
  quantity?: number;
  amountPaise: number;
}

export interface PriceBreakdown {
  baseAmountPaise: number;
  paperThicknessAmountPaise: number;
  bindingAmountPaise: number;
  laminationAmountPaise: number;
  passportPhotoAmountPaise: number;
  transparentCoverAmountPaise: number;
  pageNumberingAmountPaise: number;
  highQualityAmountPaise: number;
  urgentFeeAmountPaise: number;
  subtotalPaise: number;
  platformFeePercentage: number;
  platformFeePaise: number;
  totalAmountPaise: number;
  pageCount: number;
  effectivePages: number;
  lineItems: PriceLineItem[];
}

export interface DocumentPriceBreakdown extends PriceBreakdown {
  documentId: string;
  originalFilename?: string;
  copies: number;
  color: "color" | "bw";
  sides: "single" | "double";
  paperSize: string;
}

export interface MultiDocumentPriceBreakdown {
  items: DocumentPriceBreakdown[];
  totalPages: number;
  subtotalPaise: number;
  platformFeePercentage: number;
  platformFeePaise: number;
  totalAmountPaise: number;
  pageCount: number;
  effectivePages: number;
  lineItems: PriceLineItem[];
}

export async function calculateOrderPrice(
  shopId: string,
  documentId: string,
  options: CreateOrderInput["printOptions"],
  internalOpts?: { skipMinOrderCheck?: boolean }
): Promise<PriceBreakdown> {
  const supabase = getServiceRoleClient();

  // Fetch both document metadata and shop pricing concurrently
  const [docResult, pricingResult] = await Promise.all([
    supabase
      .from("documents")
      .select("page_count, shop_id, status")
      .eq("id", documentId)
      .single(),
    supabase
      .from("pricing")
      .select(
        "color_rate_paise, bw_rate_paise, staple_rate_paise, spiral_binding_rate_paise, hardbound_rate_paise, lamination_rate_paise, urgent_fee_percent, config"
      )
      .eq("shop_id", shopId)
      .single(),
  ]);

  const { data: doc, error: docError } = docResult;
  const { data: pricing, error: pricingError } = pricingResult;

  if (docError || !doc) {
    throw new Error("Document not found or page count not yet processed.");
  }
  if (doc.shop_id !== shopId) {
    throw new Error("Document does not belong to the specified shop.");
  }
  if ((doc as { status?: string | null }).status && (doc as { status?: string | null }).status !== "ready") {
    throw new Error("Document upload/processing is not complete yet.");
  }
  if (!doc.page_count || Number(doc.page_count) <= 0) {
    throw new Error("Verified document page count is not available yet.");
  }

  const maxDocPages = Math.max(1, Number(doc.page_count || 1));
  let pageCount = maxDocPages;

  if (options.pageRangeText && options.pageRangeText.trim().length > 0) {
    const parsedRange = parsePageRangeExpression(options.pageRangeText, maxDocPages);
    if (parsedRange.error) {
      throw new Error(parsedRange.error);
    }
    if (parsedRange.totalPages && parsedRange.totalPages > 0) {
      pageCount = parsedRange.totalPages;
    }
  } else if (options.pageRanges && options.pageRanges.length > 0) {
    const uniquePages = new Set<number>();
    for (const r of options.pageRanges) {
      if (r.start < 1 || r.end < r.start || r.end > maxDocPages) {
        throw new Error(`Page range (${r.start}-${r.end}) exceeds document page count (${maxDocPages}).`);
      }
      for (let i = r.start; i <= r.end; i++) uniquePages.add(i);
    }
    pageCount = uniquePages.size;
  } else {
    if (options.pageRangeEnd && doc.page_count && options.pageRangeEnd > doc.page_count) {
      throw new Error(`Page range end (${options.pageRangeEnd}) exceeds document page count (${doc.page_count}).`);
    }
    pageCount =
      options.pageRangeStart && options.pageRangeEnd
        ? options.pageRangeEnd - options.pageRangeStart + 1
        : doc.page_count;
  }

  if (!pageCount || pageCount <= 0) {
    throw new Error("Invalid page count.");
  }

  if (pricingError || !pricing) {
    throw new Error("This shop has not configured pricing yet.");
  }

  const pricingRow = pricing as PricingDbRow;
  const explicitServices = hasExplicitShopServicesConfig(pricingRow);
  const fullConfig = hydratePricingConfig(pricingRow);
  const services = hydrateShopServices(pricingRow);
  const rawConfigObj =
    typeof pricingRow.config === "object" && pricingRow.config !== null
      ? (pricingRow.config as Record<string, unknown>)
      : null;
  const rawRulesObj =
    rawConfigObj && typeof rawConfigObj.rules === "object" && rawConfigObj.rules !== null
      ? (rawConfigObj.rules as Record<string, unknown>)
      : null;

  // ── Validate standard printing availability & rules ────────────────────────
  const paperSizeRaw = String(options.paperSize || "");
  if (paperSizeRaw !== "A4" && paperSizeRaw !== "A3") {
    throw new Error(`Paper size '${paperSizeRaw}' is not supported.`);
  }

  const urgentFeatureEnabled = explicitServices
    ? services.extras.urgent.enabled
    : fullConfig.urgent.enabled;
  if (options.urgent && !urgentFeatureEnabled) {
    throw new Error("Urgent printing is not enabled at this shop.");
  }

  if (!options.passportPhotoOnly) {
    const maxPagesRule = Number.parseInt(fullConfig.rules.maxPages || "500", 10);
    if (Number.isFinite(maxPagesRule) && maxPagesRule > 0 && pageCount > maxPagesRule) {
      throw new Error(`Selected page count (${pageCount}) exceeds this shop's maximum of ${maxPagesRule} pages.`);
    }
  }
  if (options.color === "color" && !services.standard.color) {
    throw new Error("Color printing is not enabled at this shop.");
  }
  if (options.color === "bw" && !services.standard.bw) {
    throw new Error("Black & White printing is not enabled at this shop.");
  }
  if (options.sides === "single" && !services.standard.singleSide) {
    throw new Error("Single-sided printing is not enabled at this shop.");
  }
  if (options.sides === "double" && !services.standard.doubleSide) {
    throw new Error("Double-sided printing is not enabled at this shop.");
  }
  if (options.paperSize === "A3" && !services.standard.a3) {
    throw new Error("A3 paper size is not supported by this shop.");
  }
  if (options.paperSize === "A4" && !services.standard.a4) {
    throw new Error("A4 paper size is not supported by this shop.");
  }
  if (explicitServices) {
    if (options.paperQuality === "Standard" && !services.standard.standardQuality) {
      throw new Error("Standard paper quality is not enabled at this shop.");
    }
    if (
      (options.paperQuality === "High" || options.paperQuality === "Premium" || options.paperQuality === "Glossy") &&
      !services.standard.highQuality &&
      !services.extras.highQuality.enabled
    ) {
      throw new Error("High paper quality is not enabled at this shop.");
    }
    if (options.orientation === "portrait" && !services.standard.portrait) {
      throw new Error("Portrait orientation is not enabled at this shop.");
    }
    if (options.orientation === "landscape" && !services.standard.landscape) {
      throw new Error("Landscape orientation is not enabled at this shop.");
    }
  }

  // ── Base printing calculation ──────────────────────────────────────────────
  const sheetsPerCopy =
    options.sides === "double" ? Math.ceil(pageCount / 2) : pageCount;
  const effectivePages = sheetsPerCopy * options.copies;

  let perSheetRatePaise: number;
  if (explicitServices) {
    const tier = options.color === "color" ? fullConfig.print.color : fullConfig.print.bw;
    const sizePrefix = options.paperSize === "A3" ? "a3" : "a4";
    const sideSuffix = options.sides === "double" ? "double" : "single";
    const tierKey = `${sizePrefix}_${sideSuffix}` as keyof typeof tier;
    perSheetRatePaise = rupeesToPaise(tier[tierKey]);
  } else {
    perSheetRatePaise =
      options.color === "color"
        ? pricingRow.color_rate_paise
        : pricingRow.bw_rate_paise;
  }

  if (options.passportPhotoOnly && !options.passportPhoto) {
    throw new Error("Passport photo service must be selected for passport-only orders.");
  }
  if (
    options.passportPhotoOnly &&
    (options.binding !== "none" ||
      options.spiralBinding ||
      options.lamination ||
      options.transparentCover ||
      options.pageNumbering)
  ) {
    throw new Error("Document finishing services cannot be combined with passport-photo-only orders.");
  }

  const baseAmountPaise = options.passportPhotoOnly ? 0 : effectivePages * perSheetRatePaise;
  const lineItems: PriceLineItem[] = options.passportPhotoOnly
    ? []
    : [
        {
          key: "printing",
          label: `Printing (${options.paperSize}, ${options.color === "color" ? "Color" : "B&W"}, ${options.sides === "double" ? "Double Side" : "Single Side"})`,
          detail: `${pageCount} ${pageCount === 1 ? "page" : "pages"} × ${options.copies} ${options.copies === 1 ? "copy" : "copies"}`,
          quantity: options.copies,
          amountPaise: baseAmountPaise,
        },
      ];

  const paperThicknessAmountPaise = 0;

  // ── Binding & Finishing validation + calculation ───────────────────────────
  const bindingQty = options.bindingQuantity ?? options.copies;
  let bindingAmountPaise = 0;
  const resolvedBinding =
    options.binding === "none" && options.spiralBinding ? "spiral" : options.binding;

  if (resolvedBinding === "spiral") {
    if (!services.binding.spiral.enabled) {
      throw new Error("Spiral binding is not offered by this shop.");
    }
    const subtype = (options.bindingSubtype || "").trim().toLowerCase();
    let unitBindingPaise = pricingRow.spiral_binding_rate_paise ?? 0;

    if (explicitServices) {
      if (subtype === "metal") {
        if (!services.binding.spiral.metalEnabled) {
          throw new Error("Metal spiral binding is not enabled at this shop.");
        }
        unitBindingPaise = rupeesToPaise(services.binding.spiral.metalPrice);
      } else if (subtype === "plastic" || !subtype) {
        if (services.binding.spiral.plasticEnabled) {
          unitBindingPaise = rupeesToPaise(services.binding.spiral.plasticPrice);
        } else if (services.binding.spiral.metalEnabled && !subtype) {
          unitBindingPaise = rupeesToPaise(services.binding.spiral.metalPrice);
        } else {
          throw new Error("Plastic spiral binding is not enabled at this shop.");
        }
      } else {
        throw new Error(`Unsupported spiral binding type: ${options.bindingSubtype}`);
      }
    }
    const spiralColorLabel = options.spiralColor ? `Colour: ${options.spiralColor}` : null;
    const spiralTypeLabel = subtype
      ? `${subtype.charAt(0).toUpperCase()}${subtype.slice(1)}`
      : null;
    bindingAmountPaise = unitBindingPaise * bindingQty;
    lineItems.push({
      key: "binding",
      label: `Spiral Binding${spiralTypeLabel ? ` (${spiralTypeLabel})` : ""}`,
      ...(spiralColorLabel ? { detail: spiralColorLabel } : {}),
      quantity: bindingQty,
      amountPaise: bindingAmountPaise,
    });
  } else if (resolvedBinding === "soft") {
    if (!services.binding.soft.enabled) {
      throw new Error("Soft binding is not offered by this shop.");
    }
    if (
      options.bindingSubtype &&
      services.binding.soft.types.length > 0 &&
      !services.binding.soft.types.includes(options.bindingSubtype)
    ) {
      throw new Error(`Selected soft binding option '${options.bindingSubtype}' is not offered by this shop.`);
    }
    const unitBindingPaise = rupeesToPaise(services.binding.soft.price);
    bindingAmountPaise = unitBindingPaise * bindingQty;
    lineItems.push({
      key: "binding",
      label: `Soft Binding${options.bindingSubtype ? ` (${options.bindingSubtype})` : ""}`,
      quantity: bindingQty,
      amountPaise: bindingAmountPaise,
    });
  } else if (resolvedBinding === "hard" || resolvedBinding === "hardbound") {
    if (!services.binding.hard.enabled) {
      throw new Error("Hard binding is not offered by this shop.");
    }
    if (
      explicitServices &&
      options.bindingSubtype &&
      services.binding.hard.types.length > 0 &&
      !services.binding.hard.types.includes(options.bindingSubtype)
    ) {
      throw new Error(`Selected hard binding option '${options.bindingSubtype}' is not offered by this shop.`);
    }
    const unitBindingPaise = explicitServices
      ? rupeesToPaise(services.binding.hard.price)
      : pricingRow.hardbound_rate_paise ?? 0;
    bindingAmountPaise = unitBindingPaise * bindingQty;
    lineItems.push({
      key: "binding",
      label: `Hard Binding${options.bindingSubtype ? ` (${options.bindingSubtype})` : ""}`,
      quantity: bindingQty,
      amountPaise: bindingAmountPaise,
    });
  } else if (options.binding === "staple") {
    if ((pricingRow.staple_rate_paise ?? 0) <= 0) {
      throw new Error("Staple binding is not configured at this shop.");
    }
    const unitBindingPaise = pricingRow.staple_rate_paise ?? 0;
    bindingAmountPaise = unitBindingPaise * bindingQty;
    if (bindingAmountPaise > 0) {
      lineItems.push({
        key: "binding",
        label: "Stapled",
        quantity: bindingQty,
        amountPaise: bindingAmountPaise,
      });
    }
  }

  // ── Additional Services ────────────────────────────────────────────────────
  let laminationAmountPaise = 0;
  if (options.lamination) {
    if (!services.additional.lamination.enabled) {
      throw new Error("Lamination is not offered by this shop.");
    }
    const lamSize = options.laminationSize || (options.paperSize === "A3" ? "A3" : "A4");
    if (lamSize === "A3" && !services.additional.lamination.a3Enabled) {
      throw new Error("A3 lamination is not offered by this shop.");
    }
    if (lamSize === "A4" && !services.additional.lamination.a4Enabled) {
      throw new Error("A4 lamination is not offered by this shop.");
    }
    const lamUnitPaise = explicitServices
      ? rupeesToPaise(
          lamSize === "A3"
            ? services.additional.lamination.a3Price
            : services.additional.lamination.a4Price
        )
      : pricingRow.lamination_rate_paise ?? 0;
    const lamQty = options.laminationQuantity ?? pageCount * options.copies;
    laminationAmountPaise = lamUnitPaise * lamQty;
    lineItems.push({
      key: "lamination",
      label: `Lamination (${lamSize})`,
      quantity: lamQty,
      amountPaise: laminationAmountPaise,
    });
  }

  let passportPhotoAmountPaise = 0;
  if (options.passportPhoto) {
    const ppConfig = services.additional.passportPhoto;
    if (!ppConfig.enabled) {
      throw new Error("Passport-size photo printing is not offered by this shop.");
    }
    const requestedSize = options.passportPhotoSize?.trim();
    if (requestedSize && !ppConfig.dimensions.includes(requestedSize)) {
      throw new Error(`Photo size '${requestedSize}' is not offered by this shop.`);
    }
    const requestedFinish = options.passportPhotoFinish;
    if (requestedFinish === "Glossy" && !ppConfig.glossyEnabled) {
      throw new Error("Glossy paper finish is not offered for passport photos by this shop.");
    }
    if (requestedFinish === "Matte" && !ppConfig.matteEnabled) {
      throw new Error("Matte paper finish is not offered for passport photos by this shop.");
    }
    const pkgIdx = options.passportPhotoPackageIndex ?? 0;
    const pkg = ppConfig.packages[pkgIdx];
    if (!pkg) {
      throw new Error("Invalid passport photo package selected.");
    }
    const photoQty = options.passportPhotoQuantity ?? 1;
    passportPhotoAmountPaise = rupeesToPaise(pkg.price) * photoQty;
    const resolvedSize = requestedSize || ppConfig.dimensions[0] || "35 × 45 mm";
    const resolvedFinish =
      requestedFinish || (ppConfig.glossyEnabled ? "Glossy" : "Matte");
    lineItems.push({
      key: "passport_photo",
      label: `Passport Photos (${pkg.label})`,
      detail: `${resolvedSize} · ${resolvedFinish}`,
      quantity: photoQty,
      amountPaise: passportPhotoAmountPaise,
    });
  }

  let transparentCoverAmountPaise = 0;
  if (options.transparentCover) {
    if (!services.additional.transparentCover.enabled) {
      throw new Error("Transparent cover is not offered by this shop.");
    }
    const coverQty = options.transparentCoverQuantity ?? options.copies;
    transparentCoverAmountPaise =
      rupeesToPaise(services.additional.transparentCover.price) * coverQty;
    lineItems.push({
      key: "transparent_cover",
      label: "Transparent Cover",
      quantity: coverQty,
      amountPaise: transparentCoverAmountPaise,
    });
  }

  let pageNumberingAmountPaise = 0;
  if (options.pageNumbering) {
    if (!services.additional.pageNumbering.enabled) {
      throw new Error("Page numbering is not offered by this shop.");
    }
    const pnUnitPaise = rupeesToPaise(services.additional.pageNumbering.price);
    const pnMultiplier =
      services.additional.pageNumbering.pricingMode === "per_page"
        ? pageCount * options.copies
        : options.copies;
    pageNumberingAmountPaise = pnUnitPaise * pnMultiplier;
    if (pageNumberingAmountPaise > 0) {
      lineItems.push({
        key: "page_numbering",
        label: `Page Numbering (${services.additional.pageNumbering.pricingMode === "per_page" ? "per page" : "per copy"})`,
        quantity: pnMultiplier,
        amountPaise: pageNumberingAmountPaise,
      });
    }
  }

  // ── Extras ─────────────────────────────────────────────────────────────────
  let highQualityAmountPaise = 0;
  if (options.highQuality) {
    if (explicitServices && !services.extras.highQuality.enabled && !services.standard.highQuality) {
      throw new Error("High quality printing extra is not enabled at this shop.");
    }
    if (services.extras.highQuality.enabled) {
      highQualityAmountPaise = rupeesToPaise(services.extras.highQuality.price) * options.copies;
      if (highQualityAmountPaise > 0) {
        lineItems.push({
          key: "high_quality",
          label: "High Quality Printing",
          quantity: options.copies,
          amountPaise: highQualityAmountPaise,
        });
      }
    }
  }

  const totalAmountPaise =
    baseAmountPaise +
    paperThicknessAmountPaise +
    bindingAmountPaise +
    laminationAmountPaise +
    passportPhotoAmountPaise +
    transparentCoverAmountPaise +
    pageNumberingAmountPaise +
    highQualityAmountPaise;

  // Enforce shop minimum order amount when explicitly configured in pricing.config.rules
  if (!internalOpts?.skipMinOrderCheck && rawRulesObj && rawRulesObj.minOrder !== undefined) {
    const minOrderPaise = rupeesToPaise(String(rawRulesObj.minOrder));
    if (minOrderPaise > 0 && totalAmountPaise < minOrderPaise) {
      throw new Error(`Minimum order amount for this shop is ₹${(minOrderPaise / 100).toFixed(2)}.`);
    }
  }

  // Priority/urgent surcharge UI was removed; urgent requests to disabled shops fail above.
  const urgentFeeAmountPaise = 0;

  const subtotalPaise = totalAmountPaise;
  const platformFeePercentage = PLATFORM_FEE_PERCENTAGE;
  const platformFeePaise = calculatePlatformFeePaise(subtotalPaise);
  const finalTotalPaise = subtotalPaise + platformFeePaise;

  lineItems.push({
    key: "platform_fee",
    label: `Platform Fee (${platformFeePercentage}%)`,
    amountPaise: platformFeePaise,
  });

  return {
    baseAmountPaise,
    paperThicknessAmountPaise,
    bindingAmountPaise,
    laminationAmountPaise,
    passportPhotoAmountPaise,
    transparentCoverAmountPaise,
    pageNumberingAmountPaise,
    highQualityAmountPaise,
    urgentFeeAmountPaise,
    subtotalPaise,
    platformFeePercentage,
    platformFeePaise,
    totalAmountPaise: finalTotalPaise,
    pageCount,
    effectivePages,
    lineItems,
  };
}

/**
 * Calculates an itemized multi-document bill for one shop. Each document is
 * verified and priced independently; the 2% Platform Fee is applied once to
 * the combined printing + service subtotal in integer paise.
 */
export async function calculateMultiDocumentOrderPrice(
  shopId: string,
  items: Array<{ documentId: string; printOptions: CreateOrderInput["printOptions"] }>
): Promise<MultiDocumentPriceBreakdown> {
  if (!items || items.length === 0) {
    throw new Error("At least one document is required to calculate order pricing.");
  }

  if (items.length === 1) {
    const single = await calculateOrderPrice(shopId, items[0].documentId, items[0].printOptions);
    const supabase = getServiceRoleClient();
    const { data: docMeta } = await supabase
      .from("documents")
      .select("original_filename")
      .eq("id", items[0].documentId)
      .maybeSingle();

    return {
      items: [
        {
          ...single,
          documentId: items[0].documentId,
          originalFilename: docMeta?.original_filename ?? undefined,
          copies: Math.max(1, items[0].printOptions.copies || 1),
          color: items[0].printOptions.color,
          sides: items[0].printOptions.sides,
          paperSize: items[0].printOptions.paperSize || "A4",
        },
      ],
      totalPages: single.pageCount,
      subtotalPaise: single.subtotalPaise,
      platformFeePercentage: single.platformFeePercentage,
      platformFeePaise: single.platformFeePaise,
      totalAmountPaise: single.totalAmountPaise,
      pageCount: single.pageCount,
      effectivePages: single.effectivePages,
      lineItems: single.lineItems,
    };
  }

  const supabase = getServiceRoleClient();
  const docIds = items.map((i) => i.documentId);
  const [{ data: docRows }, { data: pricingRow }] = await Promise.all([
    supabase
      .from("documents")
      .select("id, original_filename")
      .in("id", docIds),
    supabase
      .from("pricing")
      .select("config")
      .eq("shop_id", shopId)
      .single(),
  ]);
  const nameById = new Map<string, string>(
    (docRows ?? []).map((d: { id: string; original_filename?: string | null }) => [
      d.id,
      d.original_filename || "Document",
    ])
  );

  // Price each document independently using shop pricing, applying order-level finishing extras once,
  // then evaluate minOrder & 2% Platform Fee once on the combined subtotal.
  const perDocBreakdowns = await Promise.all(
    items.map(async (item, index) => {
      const opts: CreateOrderInput["printOptions"] =
        index === 0
          ? item.printOptions
          : {
              ...item.printOptions,
              binding: "none",
              spiralBinding: false,
              spiralColor: undefined,
              bindingSubtype: undefined,
              bindingQuantity: undefined,
              lamination: false,
              laminationSize: undefined,
              laminationQuantity: undefined,
              transparentCover: false,
              transparentCoverQuantity: undefined,
              pageNumbering: false,
              passportPhoto: false,
              passportPhotoOnly: false,
              highQuality: false,
            };
      const breakdown = await calculateOrderPrice(shopId, item.documentId, opts, {
        skipMinOrderCheck: true,
      });
      return {
        ...breakdown,
        documentId: item.documentId,
        originalFilename: nameById.get(item.documentId),
        copies: Math.max(1, item.printOptions.copies || 1),
        color: item.printOptions.color,
        sides: item.printOptions.sides,
        paperSize: item.printOptions.paperSize || "A4",
      };
    })
  );

  const subtotalPaise = perDocBreakdowns.reduce((sum, d) => sum + d.subtotalPaise, 0);

  const rawRulesObj =
    pricingRow?.config &&
    typeof pricingRow.config === "object" &&
    !Array.isArray(pricingRow.config)
      ? ((pricingRow.config as Record<string, unknown>).rules as Record<string, unknown> | undefined)
      : undefined;
  if (rawRulesObj && rawRulesObj.minOrder !== undefined) {
    const minOrderPaise = rupeesToPaise(String(rawRulesObj.minOrder));
    if (minOrderPaise > 0 && subtotalPaise < minOrderPaise) {
      throw new Error(`Minimum order amount for this shop is ₹${(minOrderPaise / 100).toFixed(2)}.`);
    }
  }
  const totalPages = perDocBreakdowns.reduce((sum, d) => sum + d.pageCount, 0);
  const effectivePages = perDocBreakdowns.reduce((sum, d) => sum + d.effectivePages, 0);
  const platformFeePercentage = PLATFORM_FEE_PERCENTAGE;
  const platformFeePaise = calculatePlatformFeePaise(subtotalPaise);
  const totalAmountPaise = subtotalPaise + platformFeePaise;

  const lineItems: PriceLineItem[] = perDocBreakdowns.map((doc, idx) => ({
    key: `document_${idx + 1}`,
    label: doc.originalFilename || `Document ${idx + 1}`,
    detail: `${doc.pageCount} pg × ${doc.copies} ${doc.copies === 1 ? "copy" : "copies"} (${doc.color === "color" ? "Color" : "B&W"})`,
    quantity: doc.copies,
    amountPaise: doc.subtotalPaise,
  }));

  lineItems.push({
    key: "platform_fee",
    label: `Platform Fee (${platformFeePercentage}%)`,
    amountPaise: platformFeePaise,
  });

  return {
    items: perDocBreakdowns,
    totalPages,
    subtotalPaise,
    platformFeePercentage,
    platformFeePaise,
    totalAmountPaise,
    pageCount: totalPages,
    effectivePages,
    lineItems,
  };
}
