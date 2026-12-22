export type DayKey =
  | "sunday"
  | "monday"
  | "tuesday"
  | "wednesday"
  | "thursday"
  | "friday"
  | "saturday";

export type BusinessHoursMap = Partial<Record<DayKey, { open?: string; close?: string }>> | null | undefined;

const DAY_KEYS: DayKey[] = [
  "sunday",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
];

function parseMinutes(hhmm?: string): number | null {
  if (!hhmm || typeof hhmm !== "string") return null;
  const match = hhmm.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return null;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (h < 0 || h > 24 || m < 0 || m > 59) return null;
  if (h === 24 && m > 0) return null;
  return h * 60 + m;
}

export function formatTime12h(hhmm?: string): string {
  const mins = parseMinutes(hhmm);
  if (mins === null) return "";
  const h24 = Math.floor(mins / 60) % 24;
  const m = mins % 60;
  const period = h24 >= 12 ? "PM" : "AM";
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return m === 0 ? `${h12} ${period}` : `${h12}:${String(m).padStart(2, "0")} ${period}`;
}

export interface ShopHoursStatus {
  hasSchedule: boolean;
  isOpenNow: boolean | null;
  is247: boolean;
  hoursLabel: string;
}

/**
 * Evaluates a shop's `business_hours` JSON object against current Asia/Kolkata (IST) time.
 * Never invents fake hours when `business_hours` is null/empty.
 */
export function evaluateBusinessHours(
  rawHours: unknown,
  now: Date = new Date()
): ShopHoursStatus {
  let parsed: BusinessHoursMap = null;
  if (typeof rawHours === "string") {
    try {
      parsed = JSON.parse(rawHours) as BusinessHoursMap;
    } catch {
      parsed = null;
    }
  } else if (rawHours && typeof rawHours === "object") {
    parsed = rawHours as BusinessHoursMap;
  }

  if (!parsed || Object.keys(parsed).length === 0) {
    return {
      hasSchedule: false,
      isOpenNow: null,
      is247: false,
      hoursLabel: "Hours not listed",
    };
  }

  const allSeven24h = DAY_KEYS.every((day) => {
    const slot = parsed?.[day];
    if (!slot) return false;
    const openMins = parseMinutes(slot.open);
    const closeMins = parseMinutes(slot.close);
    return (
      openMins !== null &&
      closeMins !== null &&
      ((openMins === 0 && (closeMins >= 1439 || closeMins === 0)) || closeMins - openMins >= 1439)
    );
  });

  if (allSeven24h) {
    return {
      hasSchedule: true,
      isOpenNow: true,
      is247: true,
      hoursLabel: "Open 24/7",
    };
  }

  // Compute current weekday and minute-of-day in Asia/Kolkata
  const istParts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Kolkata",
    weekday: "long",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(now);

  const weekdayStr = (istParts.find((p) => p.type === "weekday")?.value || "monday").toLowerCase() as DayKey;
  const hourVal = Number(istParts.find((p) => p.type === "hour")?.value || 0) % 24;
  const minuteVal = Number(istParts.find((p) => p.type === "minute")?.value || 0);
  const currentMins = hourVal * 60 + minuteVal;

  const todaySlot = parsed[weekdayStr];
  if (!todaySlot || !todaySlot.open || !todaySlot.close) {
    return {
      hasSchedule: true,
      isOpenNow: false,
      is247: false,
      hoursLabel: "Closed today",
    };
  }

  const openMins = parseMinutes(todaySlot.open);
  const closeMins = parseMinutes(todaySlot.close);
  if (openMins === null || closeMins === null) {
    return {
      hasSchedule: true,
      isOpenNow: null,
      is247: false,
      hoursLabel: "Hours vary",
    };
  }

  const isOpenNow =
    closeMins >= openMins
      ? currentMins >= openMins && currentMins < closeMins
      : currentMins >= openMins || currentMins < closeMins;

  const closeFormatted = formatTime12h(todaySlot.close);
  const openFormatted = formatTime12h(todaySlot.open);

  return {
    hasSchedule: true,
    isOpenNow,
    is247: false,
    hoursLabel: isOpenNow
      ? `Open until ${closeFormatted}`
      : currentMins < openMins
        ? `Opens ${openFormatted}`
        : `Closed · Opens ${openFormatted}`,
  };
}
