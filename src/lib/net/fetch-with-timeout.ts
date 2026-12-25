export class RequestTimeoutError extends Error {
  readonly timeoutMs: number;

  constructor(
    message = "The request timed out. Please try again.",
    timeoutMs = 10_000
  ) {
    super(message);
    this.name = "RequestTimeoutError";
    this.timeoutMs = timeoutMs;
  }
}

export class OfflineNetworkError extends Error {
  constructor(
    message = "You appear to be offline. Please check your connection and try again."
  ) {
    super(message);
    this.name = "OfflineNetworkError";
  }
}

export function isAbortError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const name = (error as { name?: unknown }).name;
  return name === "AbortError";
}

export function getNetworkErrorMessage(
  error: unknown,
  fallbackMessage: string
): string {
  if (error instanceof OfflineNetworkError) {
    return error.message;
  }
  if (error instanceof RequestTimeoutError) {
    return error.message;
  }
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    return "You appear to be offline. Please check your connection and try again.";
  }
  if (error instanceof Error) {
    if (/failed to fetch|networkerror|load failed/i.test(error.message)) {
      return "Network connection interrupted. Please check your internet and try again.";
    }
    if (error.message.trim().length > 0 && error.name !== "AbortError") {
      return error.message;
    }
  }
  return fallbackMessage;
}

export interface FetchWithTimeoutInit extends RequestInit {
  timeoutMs?: number;
  timeoutMessage?: string;
}

/**
 * Wraps `fetch` with a bounded timeout, offline detection, and safe cleanup of
 * timers and linked external `AbortSignal` listeners.
 */
export async function fetchWithTimeout(
  input: RequestInfo | URL,
  init: FetchWithTimeoutInit = {}
): Promise<Response> {
  const {
    timeoutMs = 10_000,
    timeoutMessage = "Request timed out. Please try again.",
    signal: externalSignal,
    ...fetchInit
  } = init;

  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    throw new OfflineNetworkError();
  }

  if (externalSignal?.aborted) {
    throw externalSignal.reason instanceof Error
      ? externalSignal.reason
      : new DOMException("The operation was aborted", "AbortError");
  }

  const controller = new AbortController();
  let timedOut = false;

  const onExternalAbort = () => {
    controller.abort(externalSignal?.reason);
  };

  if (externalSignal) {
    externalSignal.addEventListener("abort", onExternalAbort, { once: true });
  }

  const timeoutId = setTimeout(() => {
    timedOut = true;
    controller.abort(new RequestTimeoutError(timeoutMessage, timeoutMs));
  }, Math.max(1, timeoutMs));

  try {
    return await fetch(input, {
      ...fetchInit,
      signal: controller.signal,
    });
  } catch (error) {
    if (timedOut) {
      throw new RequestTimeoutError(timeoutMessage, timeoutMs);
    }
    if (externalSignal?.aborted) {
      throw error;
    }
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      throw new OfflineNetworkError();
    }
    throw error;
  } finally {
    clearTimeout(timeoutId);
    if (externalSignal) {
      externalSignal.removeEventListener("abort", onExternalAbort);
    }
  }
}

/**
 * Races an arbitrary async operation (such as a Supabase SDK call) against a
 * bounded timeout and clears the timer on completion.
 */
export async function promiseWithTimeout<T>(
  promise: Promise<T>,
  timeoutMs = 8_000,
  timeoutMessage = "Operation timed out. Please try again."
): Promise<T> {
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    throw new OfflineNetworkError();
  }

  let timeoutId: ReturnType<typeof setTimeout> | undefined;

  const timeoutPromise = new Promise<never>((_, reject) => {
    timeoutId = setTimeout(() => {
      reject(new RequestTimeoutError(timeoutMessage, timeoutMs));
    }, Math.max(1, timeoutMs));
  });

  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    if (timeoutId !== undefined) {
      clearTimeout(timeoutId);
    }
  }
}
