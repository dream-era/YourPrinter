import {
  normalizeBinding,
  normalizePaperSize,
  parsePageRangeExpression,
  SPIRAL_COLORS,
  PAPER_THICKNESS_OPTIONS,
  type BindingOption,
  type SpiralColorOption,
  type PaperThicknessOption,
} from "@/lib/validations/payment";

export interface PrintFlowState {
  shopId: string;
  shopName: string;
  documentId: string;
  fileName: string;
  pages: number;
  colorMode: "bw" | "color";
  duplex: boolean;
  copies: number;
  pageRangeText: string;
  paperSize: "A4" | "A3";
  paperThickness?: PaperThicknessOption;
  paperQuality: "Standard" | "High" | "Premium" | "Glossy";
  orientation: "portrait" | "landscape";
  binding: BindingOption;
  spiralColor: SpiralColorOption;
  bindingSubtype: string;
  bindingQuantity: number;
  lamination: boolean;
  laminationSize: "A4" | "A3";
  laminationQuantity: number;
  transparentCover: boolean;
  transparentCoverQuantity: number;
  pageNumbering: boolean;
  passportPhoto: boolean;
  passportPhotoOnly: boolean;
  passportPhotoSize: string;
  passportPhotoFinish: "Glossy" | "Matte";
  passportPhotoDocumentId: string;
  passportPhotoFileName: string;
  passportPhotoPackageIndex: number;
  passportPhotoPackageLabel: string;
  passportPhotoQuantity: number;
  highQuality: boolean;
  autoBothSides: boolean;
  specialInstructions: string;
}

export function buildPrintOptionsPayload(state: PrintFlowState) {
  const trimmedRange = state.pageRangeText.trim();
  const parsedRange = trimmedRange
    ? parsePageRangeExpression(trimmedRange, Math.max(1, state.pages))
    : null;

  const firstRange = !parsedRange?.error && parsedRange?.ranges && parsedRange.ranges.length === 1
    ? parsedRange.ranges[0]
    : null;

  const isSpiral = state.binding === "spiral";

  return {
    color: state.colorMode,
    sides: state.duplex ? ("double" as const) : ("single" as const),
    copies: Math.max(1, state.copies || 1),
    paperSize: state.paperSize,
    ...(state.paperThickness ? { paperThickness: state.paperThickness } : {}),
    paperQuality: state.paperQuality,
    orientation: state.orientation,
    binding: state.binding,
    spiralBinding: isSpiral,
    ...(isSpiral ? { spiralColor: state.spiralColor || "Black" } : {}),
    ...(state.binding !== "none" && state.bindingSubtype
      ? { bindingSubtype: state.bindingSubtype }
      : {}),
    ...(state.binding !== "none"
      ? { bindingQuantity: Math.max(1, state.bindingQuantity || 1) }
      : {}),
    lamination: state.lamination,
    ...(state.lamination
      ? {
          laminationSize: state.laminationSize,
          laminationQuantity: Math.max(1, state.laminationQuantity || 1),
        }
      : {}),
    transparentCover: state.transparentCover,
    ...(state.transparentCover
      ? { transparentCoverQuantity: Math.max(1, state.transparentCoverQuantity || 1) }
      : {}),
    pageNumbering: state.pageNumbering,
    passportPhoto: state.passportPhoto,
    passportPhotoOnly: state.passportPhotoOnly,
    ...(state.passportPhoto && state.passportPhotoDocumentId
      ? {
          passportPhotoSize: state.passportPhotoSize || "35 × 45 mm",
          passportPhotoFinish: state.passportPhotoFinish || "Glossy",
          passportPhotoDocumentId: state.passportPhotoDocumentId,
          passportPhotoFileName: state.passportPhotoFileName || "passport-photo",
          passportPhotoPackageIndex: Math.max(0, state.passportPhotoPackageIndex || 0),
          ...(state.passportPhotoPackageLabel
            ? { passportPhotoPackageLabel: state.passportPhotoPackageLabel }
            : {}),
          passportPhotoQuantity: Math.max(1, state.passportPhotoQuantity || 1),
        }
      : {}),
    urgent: false,
    highQuality: state.highQuality || state.paperQuality === "High",
    autoBothSides: state.autoBothSides,
    ...(state.specialInstructions.trim()
      ? { specialInstructions: state.specialInstructions.trim() }
      : {}),
    ...(trimmedRange ? { pageRangeText: trimmedRange } : {}),
    ...(!parsedRange?.error && parsedRange?.ranges && parsedRange.ranges.length > 0
      ? { pageRanges: parsedRange.ranges }
      : {}),
    ...(firstRange ? { pageRangeStart: firstRange.start, pageRangeEnd: firstRange.end } : {}),
  };
}

export function serializePrintFlowParams(state: PrintFlowState): URLSearchParams {
  const params = new URLSearchParams({
    shopId: state.shopId,
    shopName: state.shopName || "Print Shop",
    documentId: state.documentId,
    file: state.fileName || "Document.pdf",
    pages: String(Math.max(1, state.pages || 1)),
    copies: String(Math.max(1, state.copies || 1)),
    colorMode: state.colorMode,
    duplex: String(state.duplex),
    binding: state.binding,
    paperSize: state.paperSize,
    ...(state.paperThickness ? { paperThickness: state.paperThickness } : {}),
    paperQuality: state.paperQuality,
    orientation: state.orientation,
    lamination: String(state.lamination),
    transparentCover: String(state.transparentCover),
    highQuality: String(state.highQuality),
    autoBothSides: String(state.autoBothSides),
    pageNumbering: String(state.pageNumbering),
    passportPhoto: String(state.passportPhoto),
    passportPhotoOnly: String(state.passportPhotoOnly),
  });

  if (state.pageRangeText.trim()) {
    params.set("pageRangeText", state.pageRangeText.trim());
  }
  if (state.binding === "spiral") {
    params.set("spiralColor", state.spiralColor || "Black");
  }
  if (state.binding !== "none") {
    if (state.bindingSubtype) params.set("bindingSubtype", state.bindingSubtype);
    params.set("bindingQuantity", String(Math.max(1, state.bindingQuantity || 1)));
  }
  if (state.lamination) {
    params.set("laminationSize", state.laminationSize);
    params.set("laminationQuantity", String(Math.max(1, state.laminationQuantity || 1)));
  }
  if (state.transparentCover) {
    params.set("transparentCoverQuantity", String(Math.max(1, state.transparentCoverQuantity || 1)));
  }
  if (state.passportPhoto) {
    if (state.passportPhotoSize) {
      params.set("passportPhotoSize", state.passportPhotoSize);
    }
    params.set("passportPhotoFinish", state.passportPhotoFinish || "Glossy");
    if (state.passportPhotoDocumentId) {
      params.set("passportPhotoDocumentId", state.passportPhotoDocumentId);
    }
    if (state.passportPhotoFileName) {
      params.set("passportPhotoFileName", state.passportPhotoFileName);
    }
    params.set("passportPhotoPackageIndex", String(Math.max(0, state.passportPhotoPackageIndex || 0)));
    if (state.passportPhotoPackageLabel) {
      params.set("passportPhotoPackageLabel", state.passportPhotoPackageLabel);
    }
    params.set("passportPhotoQuantity", String(Math.max(1, state.passportPhotoQuantity || 1)));
  }
  if (state.specialInstructions.trim()) {
    params.set("specialInstructions", state.specialInstructions.trim());
  }

  return params;
}

export function parsePrintFlowParams(searchParams: URLSearchParams): PrintFlowState {
  const legacyStart = searchParams.get("pageRangeStart");
  const legacyEnd = searchParams.get("pageRangeEnd");
  const pageRangeText =
    searchParams.get("pageRangeText") ||
    (legacyStart ? (legacyEnd && legacyEnd !== legacyStart ? `${legacyStart}-${legacyEnd}` : legacyStart) : "");

  const rawQuality = searchParams.get("paperQuality");
  const paperQuality: PrintFlowState["paperQuality"] =
    rawQuality === "High" || rawQuality === "Premium" || rawQuality === "Glossy"
      ? rawQuality
      : "Standard";

  const pages = Math.max(1, parseInt(searchParams.get("pages") || "1", 10) || 1);

  const rawThickness = searchParams.get("paperThickness") as PaperThicknessOption | null;
  const paperThickness: PaperThicknessOption | undefined =
    rawThickness && (PAPER_THICKNESS_OPTIONS as readonly string[]).includes(rawThickness)
      ? rawThickness
      : undefined;

  const rawSpiralColor = searchParams.get("spiralColor") as SpiralColorOption | null;
  const spiralColor: SpiralColorOption =
    rawSpiralColor && (SPIRAL_COLORS as readonly string[]).includes(rawSpiralColor)
      ? rawSpiralColor
      : "Black";

  return {
    shopId: searchParams.get("shopId") || "",
    shopName: searchParams.get("shopName") || "Print Shop",
    documentId: searchParams.get("documentId") || "",
    fileName: searchParams.get("file") || "Document.pdf",
    pages,
    colorMode: searchParams.get("colorMode") === "color" ? "color" : "bw",
    duplex: searchParams.get("duplex") === "true",
    copies: Math.max(1, parseInt(searchParams.get("copies") || "1", 10) || 1),
    pageRangeText,
    paperSize: normalizePaperSize(searchParams.get("paperSize")) === "A3" ? "A3" : "A4",
    paperThickness,
    paperQuality,
    orientation: searchParams.get("orientation") === "landscape" ? "landscape" : "portrait",
    binding: normalizeBinding(searchParams.get("binding")),
    spiralColor,
    bindingSubtype: searchParams.get("bindingSubtype") || "",
    bindingQuantity: Math.max(1, parseInt(searchParams.get("bindingQuantity") || "1", 10) || 1),
    lamination: searchParams.get("lamination") === "true",
    laminationSize: searchParams.get("laminationSize") === "A3" ? "A3" : "A4",
    laminationQuantity: Math.max(1, parseInt(searchParams.get("laminationQuantity") || "1", 10) || 1),
    transparentCover: searchParams.get("transparentCover") === "true",
    transparentCoverQuantity: Math.max(
      1,
      parseInt(searchParams.get("transparentCoverQuantity") || "1", 10) || 1
    ),
    pageNumbering: searchParams.get("pageNumbering") === "true",
    passportPhoto: searchParams.get("passportPhoto") === "true",
    passportPhotoOnly: searchParams.get("passportPhotoOnly") === "true",
    passportPhotoSize: searchParams.get("passportPhotoSize") || "35 × 45 mm",
    passportPhotoFinish: searchParams.get("passportPhotoFinish") === "Matte" ? "Matte" : "Glossy",
    passportPhotoDocumentId: searchParams.get("passportPhotoDocumentId") || "",
    passportPhotoFileName: searchParams.get("passportPhotoFileName") || "",
    passportPhotoPackageIndex: Math.max(
      0,
      parseInt(searchParams.get("passportPhotoPackageIndex") || "0", 10) || 0
    ),
    passportPhotoPackageLabel: searchParams.get("passportPhotoPackageLabel") || "",
    passportPhotoQuantity: Math.max(
      1,
      parseInt(searchParams.get("passportPhotoQuantity") || "1", 10) || 1
    ),
    highQuality: searchParams.get("highQuality") === "true",
    autoBothSides: searchParams.get("autoBothSides") === "true",
    specialInstructions: searchParams.get("specialInstructions") || "",
  };
}
