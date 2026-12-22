import { hydrateShopServices, type PricingDbRow } from "@/lib/validations/pricing";

export function summarizeShopPricingAndServices(pricingRow?: Partial<PricingDbRow> | null): {
  startingPricePaise: number | null;
  services: string[];
} {
  if (!pricingRow) {
    return { startingPricePaise: null, services: [] };
  }

  const startingPricePaise =
    typeof pricingRow.bw_rate_paise === "number" && pricingRow.bw_rate_paise > 0
      ? pricingRow.bw_rate_paise
      : null;

  const hydrated = hydrateShopServices(pricingRow);
  const services: string[] = ["B&W"];
  if (typeof pricingRow.color_rate_paise === "number" && pricingRow.color_rate_paise > 0) {
    services.push("Color");
  }
  if (hydrated.binding.spiral.enabled) services.push("Spiral Bind");
  if (hydrated.binding.soft.enabled) services.push("Soft Bind");
  if (hydrated.binding.hard.enabled) services.push("Hard Bind");
  if (hydrated.additional.lamination.enabled) services.push("Lamination");
  if (hydrated.additional.passportPhoto.enabled) services.push("Passport Photos");
  if (hydrated.additional.transparentCover.enabled) services.push("Transparent Cover");
  if (hydrated.additional.pageNumbering.enabled) services.push("Page Numbering");

  return { startingPricePaise, services };
}
