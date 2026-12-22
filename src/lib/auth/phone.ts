export interface CountryDialOption {
  code: string;
  label: string;
  flag: string;
  minDigits: number;
  maxDigits: number;
}

export const COUNTRY_DIAL_CODES: CountryDialOption[] = [
  { code: "+91", label: "India (+91)", flag: "IN", minDigits: 10, maxDigits: 10 },
  { code: "+1", label: "USA / Canada (+1)", flag: "US", minDigits: 10, maxDigits: 10 },
  { code: "+44", label: "UK (+44)", flag: "GB", minDigits: 10, maxDigits: 10 },
  { code: "+971", label: "UAE (+971)", flag: "AE", minDigits: 9, maxDigits: 9 },
  { code: "+65", label: "Singapore (+65)", flag: "SG", minDigits: 8, maxDigits: 8 },
  { code: "+61", label: "Australia (+61)", flag: "AU", minDigits: 9, maxDigits: 9 },
];

export const DEFAULT_COUNTRY_CODE = "+91";

export interface NormalizedPhoneResult {
  ok: true;
  e164: string;
  nationalDigits: string;
  countryCode: string;
}

export interface InvalidPhoneResult {
  ok: false;
  error: string;
}

/**
 * Formats and validates a phone number into strict E.164 (`+<country><digits>`).
 * Handles pasted `+91 98765-43210`, `09876543210`, or plain 10-digit numbers cleanly.
 */
export function normalizePhoneToE164(
  rawPhone: string,
  countryCode: string = DEFAULT_COUNTRY_CODE
): NormalizedPhoneResult | InvalidPhoneResult {
  const trimmed = (rawPhone || "").trim();
  if (!trimmed) {
    return { ok: false, error: "Please enter your mobile number." };
  }

  const dial = countryCode.startsWith("+") ? countryCode : `+${countryCode.replace(/\D/g, "")}`;
  const dialDigits = dial.replace(/\D/g, "");
  if (!dialDigits) {
    return { ok: false, error: "Please select a valid country code." };
  }

  let digits = trimmed.replace(/\D/g, "");
  // If user pasted full international number starting with dial digits
  if (trimmed.startsWith("+") && digits.startsWith(dialDigits) && digits.length > dialDigits.length) {
    digits = digits.slice(dialDigits.length);
  } else if (dial === "+91" && digits.startsWith("91") && digits.length === 12) {
    digits = digits.slice(2);
  } else if (digits.startsWith("0") && digits.length >= 10) {
    digits = digits.slice(1);
  }

  if (dial === "+91") {
    if (digits.length !== 10 || !/^[6-9]\d{9}$/.test(digits)) {
      return {
        ok: false,
        error: "Enter a valid 10-digit Indian mobile number (starting with 6–9).",
      };
    }
  } else if (digits.length < 7 || digits.length > 13) {
    return {
      ok: false,
      error: "Enter a valid mobile number without spaces or special characters.",
    };
  }

  const e164 = `+${dialDigits}${digits}`;
  if (!/^\+[1-9]\d{7,14}$/.test(e164)) {
    return { ok: false, error: "Mobile number format is invalid." };
  }

  return {
    ok: true,
    e164,
    nationalDigits: digits,
    countryCode: `+${dialDigits}`,
  };
}

export interface FriendlyPhoneAuthError {
  message: string;
  providerDisabled: boolean;
}

/**
 * Translates raw Supabase GoTrue / Twilio / provider errors into clear user-facing messages.
 */
export function mapPhoneAuthError(rawMessage?: string | null): FriendlyPhoneAuthError {
  const msg = (rawMessage || "").trim();
  const lower = msg.toLowerCase();

  if (
    lower.includes("unsupported phone provider") ||
    lower.includes("phone signups are disabled") ||
    lower.includes("phone logins are disabled") ||
    lower.includes("sms provider") ||
    (lower.includes("phone") && lower.includes("disabled"))
  ) {
    return {
      providerDisabled: true,
      message:
        "SMS OTP service is currently not enabled on this server (Supabase SMS provider not configured). Please sign up with Email or Google instead.",
    };
  }

  if (lower.includes("rate limit") || lower.includes("too many requests") || lower.includes("over_sms_send_rate_limit")) {
    return {
      providerDisabled: false,
      message: "Too many OTP requests. Please wait a minute before requesting another code.",
    };
  }

  if (lower.includes("token has expired") || lower.includes("otp") && lower.includes("expired")) {
    return {
      providerDisabled: false,
      message: "This OTP has expired. Tap Resend OTP to receive a fresh 6-digit code.",
    };
  }

  if (lower.includes("invalid") && (lower.includes("token") || lower.includes("otp"))) {
    return {
      providerDisabled: false,
      message: "Incorrect 6-digit OTP code. Please check the SMS and try again.",
    };
  }

  if (lower.includes("already registered") || lower.includes("already exists")) {
    return {
      providerDisabled: false,
      message: "An account with this mobile number already exists. Please log in instead.",
    };
  }

  return {
    providerDisabled: false,
    message: msg || "Unable to complete mobile verification. Please try again.",
  };
}
