import type { SpiralColorOption } from "@/lib/validations/payment";

export interface SpiralSwatchSpec {
  color: SpiralColorOption;
  label: string;
  swatchClass: string;
  style?: React.CSSProperties;
}

export const SPIRAL_SWATCHES: SpiralSwatchSpec[] = [
  {
    color: "Black",
    label: "Black",
    swatchClass: "bg-[#111827] border-[#111827]",
  },
  {
    color: "White",
    label: "White",
    swatchClass: "bg-white border-slate-300",
  },
  {
    color: "Blue",
    label: "Blue",
    swatchClass: "bg-[#2563EB] border-[#1D4ED8]",
  },
  {
    color: "Red",
    label: "Red",
    swatchClass: "bg-[#DC2626] border-[#B91C1C]",
  },
  {
    color: "Green",
    label: "Green",
    swatchClass: "bg-[#16A34A] border-[#15803D]",
  },
  {
    color: "Transparent",
    label: "Transparent",
    swatchClass: "border-slate-300",
    style: {
      backgroundImage:
        "linear-gradient(45deg, #e2e8f0 25%, transparent 25%), linear-gradient(-45deg, #e2e8f0 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #e2e8f0 75%), linear-gradient(-45deg, transparent 75%, #e2e8f0 75%)",
      backgroundSize: "10px 10px",
      backgroundPosition: "0 0, 0 5px, 5px -5px, -5px 0",
      backgroundColor: "#ffffff",
    },
  },
];

export function getSpiralSwatch(color?: string | null): SpiralSwatchSpec | null {
  if (!color) return null;
  const found = SPIRAL_SWATCHES.find(
    (item) => item.color.toLowerCase() === color.trim().toLowerCase()
  );
  return found || null;
}
