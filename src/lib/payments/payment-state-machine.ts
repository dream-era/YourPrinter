export type PaymentState =
  | "initializing"
  | "ready_to_pay"
  | "payment_in_progress"
  | "verifying_payment"
  | "confirmation_delayed"
  | "payment_confirmed"
  | "payment_failed"
  | "payment_outcome_unknown";

export type RecoverablePaymentState =
  | "ready_to_pay"
  | "payment_in_progress"
  | "verifying_payment"
  | "confirmation_delayed"
  | "payment_outcome_unknown";

export interface PersistedPaymentRecovery {
  shopId: string;
  documentId: string;
  clientRequestId: string;
  orderId: string | null;
  razorpayOrderId: string | null;
  state: RecoverablePaymentState;
  updatedAt: number;
}

export const PAYMENT_RECOVERY_TTL_MS = 30 * 60 * 1000;

const VALID_RECOVERABLE_STATES = new Set<string>([
  "ready_to_pay",
  "payment_in_progress",
  "verifying_payment",
  "confirmation_delayed",
  "payment_outcome_unknown",
]);

export function getPaymentRecoveryStorageKey(shopId: string, documentId: string): string {
  return `yp_payment_recovery:${shopId}:${documentId}`;
}

export function isUnresolvedPaymentState(state: PaymentState): boolean {
  return (
    state === "payment_in_progress" ||
    state === "verifying_payment" ||
    state === "confirmation_delayed" ||
    state === "payment_outcome_unknown"
  );
}

function getSessionStorageSafe(): Storage | null {
  try {
    if (typeof window === "undefined" || !window.sessionStorage) return null;
    return window.sessionStorage;
  } catch {
    return null;
  }
}

export function loadPaymentRecovery(
  shopId: string,
  documentId: string,
  nowMs = Date.now()
): PersistedPaymentRecovery | null {
  if (!shopId || !documentId) return null;
  const storage = getSessionStorageSafe();
  if (!storage) return null;

  const key = getPaymentRecoveryStorageKey(shopId, documentId);
  try {
    const raw = storage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PersistedPaymentRecovery> | null;
    if (
      !parsed ||
      typeof parsed !== "object" ||
      parsed.shopId !== shopId ||
      parsed.documentId !== documentId ||
      typeof parsed.clientRequestId !== "string" ||
      parsed.clientRequestId.trim().length === 0 ||
      typeof parsed.state !== "string" ||
      !VALID_RECOVERABLE_STATES.has(parsed.state) ||
      typeof parsed.updatedAt !== "number" ||
      !Number.isFinite(parsed.updatedAt) ||
      nowMs - parsed.updatedAt > PAYMENT_RECOVERY_TTL_MS
    ) {
      storage.removeItem(key);
      return null;
    }

    return {
      shopId,
      documentId,
      clientRequestId: parsed.clientRequestId,
      orderId: typeof parsed.orderId === "string" && parsed.orderId ? parsed.orderId : null,
      razorpayOrderId:
        typeof parsed.razorpayOrderId === "string" && parsed.razorpayOrderId
          ? parsed.razorpayOrderId
          : null,
      state: parsed.state as RecoverablePaymentState,
      updatedAt: parsed.updatedAt,
    };
  } catch {
    try {
      storage.removeItem(key);
    } catch {
      // ignore storage cleanup errors
    }
    return null;
  }
}

export function savePaymentRecovery(
  payload: Omit<PersistedPaymentRecovery, "updatedAt"> & { updatedAt?: number }
): void {
  if (!payload.shopId || !payload.documentId || !payload.clientRequestId) return;
  const storage = getSessionStorageSafe();
  if (!storage) return;

  const record: PersistedPaymentRecovery = {
    shopId: payload.shopId,
    documentId: payload.documentId,
    clientRequestId: payload.clientRequestId,
    orderId: payload.orderId ?? null,
    razorpayOrderId: payload.razorpayOrderId ?? null,
    state: payload.state,
    updatedAt: payload.updatedAt ?? Date.now(),
  };

  try {
    storage.setItem(
      getPaymentRecoveryStorageKey(payload.shopId, payload.documentId),
      JSON.stringify(record)
    );
  } catch {
    // ignore quota / privacy mode storage errors
  }
}

export function clearPaymentRecovery(shopId: string, documentId: string): void {
  if (!shopId || !documentId) return;
  const storage = getSessionStorageSafe();
  if (!storage) return;
  try {
    storage.removeItem(getPaymentRecoveryStorageKey(shopId, documentId));
  } catch {
    // ignore storage errors
  }
}
