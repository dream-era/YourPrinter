export interface NotificationPreferences {
  browserEnabled: boolean;
  pushEnabled: boolean;
  notifyNewOrder: boolean;
  notifyOrderStatus: boolean;
  soundEnabled: boolean;
}

export type NotificationPreferenceKey = keyof NotificationPreferences;

export const DEFAULT_NOTIFICATION_PREFERENCES: NotificationPreferences = {
  browserEnabled: true,
  pushEnabled: true,
  notifyNewOrder: true,
  notifyOrderStatus: true,
  soundEnabled: true,
};

const REQUEST_TIMEOUT_MS = 10_000;

export function normalizePreferencesPayload(
  raw: Partial<NotificationPreferences> | null | undefined,
  fallback: NotificationPreferences = DEFAULT_NOTIFICATION_PREFERENCES
): NotificationPreferences {
  return {
    browserEnabled: Boolean(raw?.browserEnabled ?? fallback.browserEnabled),
    pushEnabled: Boolean(raw?.pushEnabled ?? fallback.pushEnabled),
    notifyNewOrder: Boolean(raw?.notifyNewOrder ?? fallback.notifyNewOrder),
    notifyOrderStatus: Boolean(raw?.notifyOrderStatus ?? fallback.notifyOrderStatus),
    soundEnabled: Boolean(raw?.soundEnabled ?? fallback.soundEnabled),
  };
}

/**
 * Fetches the authenticated user's saved notification preferences, failing
 * explicitly if the server returns an error instead of returning fake defaults.
 */
export const NOTIFICATION_PREFERENCES_ENDPOINT = "/api/notifications/preferences";

export async function fetchNotificationPreferences(
  fetchImpl: typeof fetch = fetch,
  endpoint: string = NOTIFICATION_PREFERENCES_ENDPOINT
): Promise<NotificationPreferences> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const res = await fetchImpl(endpoint, {
      signal: controller.signal,
    });
    const json = (await res.json().catch(() => ({}))) as {
      error?: string;
      preferences?: Partial<NotificationPreferences>;
    };

    if (!res.ok || !json.preferences) {
      throw new Error(json.error || "Could not load notification preferences.");
    }

    return normalizePreferencesPayload(json.preferences);
  } catch (err: unknown) {
    if (err instanceof Error && err.name === "AbortError") {
      throw new Error("Loading notification preferences timed out. Please retry.");
    }
    throw err instanceof Error ? err : new Error("Could not load notification preferences.");
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Sends a single partial preference update and returns the confirmed database row.
 */
export async function saveNotificationPreference(
  patch: Partial<NotificationPreferences>,
  fetchImpl: typeof fetch = fetch,
  endpoint: string = NOTIFICATION_PREFERENCES_ENDPOINT
): Promise<NotificationPreferences> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const res = await fetchImpl(endpoint, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
      signal: controller.signal,
    });
    const json = (await res.json().catch(() => ({}))) as {
      error?: string;
      preferences?: Partial<NotificationPreferences>;
    };

    if (!res.ok || !json.preferences) {
      throw new Error(json.error || "Could not update notification preference.");
    }

    return normalizePreferencesPayload(json.preferences);
  } catch (err: unknown) {
    if (err instanceof Error && err.name === "AbortError") {
      throw new Error("Saving notification preference timed out. Please retry.");
    }
    throw err instanceof Error ? err : new Error("Could not update notification preference.");
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Serializes notification preference mutations sequentially so rapid toggles
 * cannot overtake each other or overwrite earlier confirmed changes, and rolls
 * UI state back cleanly to the latest server-confirmed snapshot on failure.
 */
export function createSerializedPreferenceManager(
  initialPrefs: NotificationPreferences = DEFAULT_NOTIFICATION_PREFERENCES,
  saveFn: (
    patch: Partial<NotificationPreferences>
  ) => Promise<NotificationPreferences> = (patch) => saveNotificationPreference(patch)
) {
  let confirmedPrefs: NotificationPreferences = { ...initialPrefs };
  let tail: Promise<NotificationPreferences> = Promise.resolve(confirmedPrefs);
  let activeUpdates = 0;

  return {
    getConfirmed(): NotificationPreferences {
      return { ...confirmedPrefs };
    },
    setConfirmed(next: NotificationPreferences): NotificationPreferences {
      confirmedPrefs = { ...next };
      return { ...confirmedPrefs };
    },
    isBusy(): boolean {
      return activeUpdates > 0;
    },
    enqueue(params: {
      key: NotificationPreferenceKey;
      value: boolean;
      onOptimistic: (next: NotificationPreferences) => void;
      onSuccess: (saved: NotificationPreferences) => void;
      onRollback: (restored: NotificationPreferences, errorMessage: string) => void;
    }): Promise<NotificationPreferences> {
      activeUpdates += 1;
      const run = tail.then(async () => {
        const baseline = { ...confirmedPrefs };
        const optimistic = { ...baseline, [params.key]: params.value };
        params.onOptimistic(optimistic);

        try {
          const saved = await saveFn({ [params.key]: params.value });
          confirmedPrefs = { ...saved };
          params.onSuccess({ ...saved });
          return saved;
        } catch (err: unknown) {
          confirmedPrefs = { ...baseline };
          const msg =
            err instanceof Error ? err.message : "Could not update notification preference.";
          params.onRollback({ ...baseline }, msg);
          throw err;
        } finally {
          activeUpdates = Math.max(0, activeUpdates - 1);
        }
      });

      tail = run.catch(() => ({ ...confirmedPrefs }));
      return run;
    },
  };
}
