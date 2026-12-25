import { formatSimpleOrderLabel } from "@/lib/orders/order-number";

export interface ReceiptLineItem {
  label: string;
  detail?: string;
  amountPaise: number;
}

export interface ReceiptData {
  orderId: string;
  dailyOrderNumber: string;
  shopName: string;
  shopContact?: string | null;
  shopAddress?: string | null;
  paymentStatus: string;
  paidAt: string | null;
  razorpayPaymentId?: string | null;
  razorpayOrderId?: string | null;
  paymentMethod?: string | null;
  documentName: string;
  pages: number;
  copies: number;
  printingOptionsSummary: string;
  subtotalPaise: number;
  additionalChargesPaise: number;
  grandTotalPaise: number;
  lineItems?: ReceiptLineItem[];
  statusLabel?: string;
}

function toPdfSafeText(value: string): string {
  return value
    .replace(/\u20B9/g, "Rs. ")
    .replace(/\u2013|\u2014/g, "-")
    .replace(/[^\x20-\x7E\xA0-\xFF]/g, " ")
    .trim();
}

function formatInrForPdf(paise: number): string {
  return `Rs. ${(paise / 100).toFixed(2)}`;
}

function formatDateTimeIst(iso: string | null): string {
  const date = iso ? new Date(iso) : new Date();
  const safe = Number.isNaN(date.getTime()) ? new Date() : date;
  return safe.toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  });
}

function wrapLine(text: string, maxChars: number): string[] {
  const clean = toPdfSafeText(text);
  if (clean.length <= maxChars) return [clean];
  const words = clean.split(/\s+/);
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    if (!current) {
      current = word;
    } else if (current.length + 1 + word.length <= maxChars) {
      current += ` ${word}`;
    } else {
      lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);
  return lines;
}

export async function buildReceiptPdfBytes(data: ReceiptData): Promise<Uint8Array> {
  const { PDFDocument, StandardFonts, rgb } = await import("pdf-lib");
  const pdfDoc = await PDFDocument.create();
  const page = pdfDoc.addPage([595.28, 841.89]); // A4
  const fontRegular = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

  const primaryBlue = rgb(0.165, 0.357, 0.914); // #2A5BE9
  const darkText = rgb(0.067, 0.094, 0.153);
  const mutedText = rgb(0.392, 0.455, 0.545);
  const borderColor = rgb(0.86, 0.89, 0.95);
  const badgeBg = rgb(0.914, 0.941, 1.0);
  const greenBg = rgb(0.863, 0.988, 0.906);
  const greenText = rgb(0.086, 0.396, 0.204);

  const left = 48;
  const right = 547;
  const width = right - left;
  let y = 785;

  // Header brand
  page.drawText("YOURPRINTER - PAYMENT RECEIPT", {
    x: left,
    y,
    size: 16,
    font: fontBold,
    color: primaryBlue,
  });
  y -= 20;

  page.drawText(toPdfSafeText(`Shop: ${data.shopName}`), {
    x: left,
    y,
    size: 12,
    font: fontBold,
    color: darkText,
  });
  y -= 16;

  if (data.shopAddress) {
    for (const line of wrapLine(`Address: ${data.shopAddress}`, 78)) {
      page.drawText(line, { x: left, y, size: 9.5, font: fontRegular, color: mutedText });
      y -= 13;
    }
  }
  if (data.shopContact) {
    page.drawText(toPdfSafeText(`Contact: ${data.shopContact}`), {
      x: left,
      y,
      size: 9.5,
      font: fontRegular,
      color: mutedText,
    });
    y -= 14;
  }

  // Prominent Daily Order Number box
  y -= 10;
  const boxHeight = 92;
  page.drawRectangle({
    x: left,
    y: y - boxHeight,
    width,
    height: boxHeight,
    color: badgeBg,
    borderColor: primaryBlue,
    borderWidth: 1.5,
  });

  page.drawText("ORDER NUMBER", {
    x: left + 20,
    y: y - 24,
    size: 10,
    font: fontBold,
    color: primaryBlue,
  });

  page.drawText(toPdfSafeText(data.dailyOrderNumber), {
    x: left + 20,
    y: y - 66,
    size: 38,
    font: fontBold,
    color: darkText,
  });

  // PAID status pill inside box right
  page.drawRectangle({
    x: right - 115,
    y: y - 48,
    width: 95,
    height: 26,
    color: greenBg,
  });
  page.drawText(toPdfSafeText(data.paymentStatus.toUpperCase()), {
    x: right - 95,
    y: y - 39,
    size: 11,
    font: fontBold,
    color: greenText,
  });

  const formattedOrderLabel = data.dailyOrderNumber.startsWith("#") || !/^\d+$/.test(data.dailyOrderNumber)
    ? data.dailyOrderNumber
    : `#${data.dailyOrderNumber}`;
  page.drawText(toPdfSafeText(`Order: ${formattedOrderLabel}`), {
    x: right - 145,
    y: y - 72,
    size: 8.5,
    font: fontRegular,
    color: mutedText,
  });

  y -= boxHeight + 24;

  const drawRow = (label: string, value: string, boldValue = false) => {
    page.drawText(toPdfSafeText(label), {
      x: left,
      y,
      size: 10.5,
      font: fontRegular,
      color: mutedText,
    });
    const safeLines = wrapLine(value, 48);
    safeLines.forEach((line, idx) => {
      page.drawText(line, {
        x: left + 185,
        y: y - idx * 14,
        size: 10.5,
        font: boldValue ? fontBold : fontRegular,
        color: darkText,
      });
    });
    y -= Math.max(18, safeLines.length * 14 + 4);
  };

  drawRow("Payment Status:", data.paymentStatus.toUpperCase(), true);
  drawRow("Date & Time (IST):", formatDateTimeIst(data.paidAt));
  drawRow("Payment Reference:", data.razorpayPaymentId || "Verified Payment");
  if (data.razorpayOrderId) {
    drawRow("Gateway Order Ref:", data.razorpayOrderId);
  }
  drawRow("Payment Method:", data.paymentMethod || "Razorpay (Online)");
  if (data.statusLabel) {
    drawRow("Order Status:", data.statusLabel);
  }

  y -= 8;
  page.drawLine({
    start: { x: left, y },
    end: { x: right, y },
    thickness: 1,
    color: borderColor,
  });
  y -= 20;

  page.drawText("PRINT DETAILS", {
    x: left,
    y,
    size: 10.5,
    font: fontBold,
    color: primaryBlue,
  });
  y -= 18;

  drawRow("Document:", data.documentName, true);
  drawRow("Pages:", String(data.pages));
  drawRow("Copies:", String(data.copies));
  drawRow("Printing Options:", data.printingOptionsSummary);

  y -= 8;
  page.drawLine({
    start: { x: left, y },
    end: { x: right, y },
    thickness: 1,
    color: borderColor,
  });
  y -= 20;

  page.drawText("PAYMENT SUMMARY", {
    x: left,
    y,
    size: 10.5,
    font: fontBold,
    color: primaryBlue,
  });
  y -= 18;

  if (Array.isArray(data.lineItems) && data.lineItems.length > 0) {
    for (const item of data.lineItems) {
      const labelText = item.detail ? `${item.label} (${item.detail})` : item.label;
      drawRow(labelText, formatInrForPdf(item.amountPaise));
    }
  } else {
    drawRow("Subtotal:", formatInrForPdf(data.subtotalPaise));
    if (data.additionalChargesPaise > 0) {
      drawRow("Additional Charges:", formatInrForPdf(data.additionalChargesPaise));
    }
  }

  y -= 6;
  page.drawLine({
    start: { x: left, y },
    end: { x: right, y },
    thickness: 1,
    color: borderColor,
  });
  y -= 22;

  page.drawText("Grand Total:", {
    x: left,
    y,
    size: 13,
    font: fontBold,
    color: darkText,
  });
  page.drawText(formatInrForPdf(data.grandTotalPaise), {
    x: left + 185,
    y,
    size: 14,
    font: fontBold,
    color: primaryBlue,
  });

  y -= 36;
  page.drawText("Show this order number or receipt at the shop counter to collect your printout.", {
    x: left,
    y,
    size: 9.5,
    font: fontRegular,
    color: mutedText,
  });

  return pdfDoc.save();
}

export async function downloadReceiptPdf(data: ReceiptData): Promise<void> {
  const bytes = await buildReceiptPdfBytes(data);
  const blob = new Blob([Uint8Array.from(bytes)], { type: "application/pdf" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `YourPrinter-Receipt-${data.dailyOrderNumber}.pdf`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export function buildReceiptDataFromOrder(
  order: any,
  paymentMethodLabel?: string
): ReceiptData {
  const opts = order?.print_options || {};
  const colorLabel = opts.color === "color" ? "Color" : "Black & White";
  const sidesLabel = opts.sides === "double" ? "Double-Sided" : "Single-Sided";
  const sizeLabel = String(opts.paper_size || opts.paperSize || "A4").toUpperCase();
  const bindingRaw = String(opts.binding || "none");
  const bindingQty = Number(opts.bindingQuantity || 1);
  const bindingLabel =
    bindingRaw && bindingRaw !== "none"
      ? `${bindingRaw.charAt(0).toUpperCase()}${bindingRaw.slice(1)} Binding${
          bindingRaw === "spiral" && opts.spiralColor ? ` (${opts.spiralColor})` : ""
        }${opts.bindingSubtype ? ` (${opts.bindingSubtype})` : ""}${
          bindingQty > 1 ? ` x${bindingQty}` : ""
        }`
      : null;

  const sizeSummary = opts.paperThickness
    ? `${sizeLabel} (${String(opts.paperThickness)})`
    : sizeLabel;
  const optionParts = opts.passportPhotoOnly
    ? []
    : [colorLabel, sidesLabel, sizeSummary];
  if (!opts.passportPhotoOnly && opts.pageRangeText) {
    optionParts.push(`Pages: ${opts.pageRangeText}`);
  }
  if (!opts.passportPhotoOnly && bindingLabel) optionParts.push(bindingLabel);
  if (!opts.passportPhotoOnly && opts.lamination) {
    optionParts.push(
      `Lamination (${String(opts.laminationSize || "A4").toUpperCase()} x${Number(
        opts.laminationQuantity || 1
      )})`
    );
  }
  if (opts.passportPhoto) {
    const ppMeta = [
      opts.passportPhotoSize || "35 x 45 mm",
      opts.passportPhotoFinish || "Glossy",
      opts.passportPhotoPackageLabel || "Pack",
    ].join(", ");
    optionParts.push(
      `Passport Photo (${ppMeta}${
        Number(opts.passportPhotoQuantity || 1) > 1
          ? ` x${Number(opts.passportPhotoQuantity || 1)}`
          : ""
      })`
    );
  }
  if (!opts.passportPhotoOnly && opts.transparentCover) {
    optionParts.push(`Transparent Cover x${Number(opts.transparentCoverQuantity || 1)}`);
  }
  if (!opts.passportPhotoOnly && opts.pageNumbering) optionParts.push("Page Numbering");
  if (opts.highQuality) optionParts.push("High Quality");

  const grandTotalPaise = Number(order?.amount_paise || 0);
  const snapshot = opts?.priceSnapshot;
  const lineItems: ReceiptLineItem[] | undefined = Array.isArray(snapshot?.lineItems)
    ? snapshot.lineItems.map((item: any) => ({
        label: String(item.label || "Print Item"),
        detail: item.detail ? String(item.detail) : undefined,
        amountPaise: Number(item.amountPaise || 0),
      }))
    : undefined;
  const baseSubtotalPaise =
    typeof snapshot?.baseAmountPaise === "number" ? Number(snapshot.baseAmountPaise) : grandTotalPaise;
  const additionalChargesPaise =
    typeof snapshot?.baseAmountPaise === "number"
      ? Math.max(0, grandTotalPaise - baseSubtotalPaise)
      : 0;
  const isPaid =
    Boolean(order?.paid_at || order?.razorpay_payment_id) ||
    ["accepted", "printing", "ready", "completed"].includes(order?.status);

  const statusMap: Record<string, string> = {
    pending_payment: "Pending Payment",
    accepted: "Order Confirmed",
    printing: "Printing",
    ready: "Ready at Counter",
    completed: "Handed Over",
    cancelled: "Cancelled",
    failed: "Payment Failed",
  };

  return {
    orderId: String(order?.id || ""),
    dailyOrderNumber: (() => {
      const lbl = formatSimpleOrderLabel({
        id: String(order?.id || ""),
        daily_order_number: order?.daily_order_number,
        order_number: order?.order_number,
        status: order?.status,
      });
      return lbl.isSequential ? lbl.label.replace(/^#/, "") : lbl.label;
    })(),
    shopName: order?.shop?.name || "Print Shop",
    shopContact: order?.shop?.contact_phone || order?.shop?.phone || null,
    shopAddress: order?.shop?.address || null,
    paymentStatus: isPaid ? "PAID" : String(order?.status || "PENDING").toUpperCase(),
    paidAt: order?.paid_at || order?.created_at || null,
    razorpayPaymentId: order?.razorpay_payment_id || null,
    razorpayOrderId: order?.razorpay_order_id || null,
    paymentMethod:
      paymentMethodLabel ||
      (order?.razorpay_payment_id ? "Razorpay (Online)" : "Online Payment"),
    documentName:
      order?.document?.original_filename || order?.document?.fileName || "Print Document",
    pages: Number(snapshot?.effectivePages || order?.document?.page_count || opts.pages || order?.totalPages || 1),
    copies: Number(opts.copies || order?.copies || 1),
    printingOptionsSummary: optionParts.join(" · "),
    subtotalPaise: baseSubtotalPaise,
    additionalChargesPaise,
    grandTotalPaise,
    ...(lineItems && lineItems.length > 0 ? { lineItems } : {}),
    statusLabel: statusMap[String(order?.status || "")] || "Confirmed",
  };
}
