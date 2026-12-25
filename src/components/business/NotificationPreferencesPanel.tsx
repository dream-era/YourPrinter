"use client";

import React, { useEffect, useState, useCallback, useRef } from "react";
import {
  Bell,
  BellOff,
  Smartphone,
  Volume2,
  CheckCircle2,
  AlertTriangle,
  Loader2,
} from "lucide-react";
import { toast } from "sonner";
import {
  createSerializedPreferenceManager,
  DEFAULT_NOTIFICATION_PREFERENCES,
  fetchNotificationPreferences,
  type NotificationPreferences,
} from "@/lib/notifications/preferences-client";

export type NotificationPrefs = NotificationPreferences;

export const DEFAULT_PREFS: NotificationPrefs = DEFAULT_NOTIFICATION_PREFERENCES;

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const rawData = window.atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export function playOrderAlertChime() {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(660, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(880, ctx.currentTime + 0.14);
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.28);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.3);
  } catch {
    // Ignore autoplay / audio context restrictions silently
  }
}

export default function NotificationPreferencesPanel({
  externalPrefs,
  onPrefsUpdated,
  compact = false,
}: {
  externalPrefs?: NotificationPrefs;
  onPrefsUpdated?: (prefs: NotificationPrefs) => void;
  compact?: boolean;
}) {
  const [prefs, setPrefs] = useState<NotificationPrefs>(externalPrefs || DEFAULT_PREFS);
  const [loading, setLoading] = useState(!externalPrefs);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const prefsManagerRef = useRef(
    createSerializedPreferenceManager(externalPrefs || DEFAULT_PREFS)
  );

  const [permission, setPermission] = useState<NotificationPermission | "unsupported">("default");
  const [pushConfigured, setPushConfigured] = useState(false);
  const [pushConfigReason, setPushConfigReason] = useState<string | null>(null);
  const [vapidPublicKey, setVapidPublicKey] = useState<string | null>(null);
  const [deviceCount, setDeviceCount] = useState(0);
  const [thisDeviceSubscribed, setThisDeviceSubscribed] = useState(false);
  const [subscribingPush, setSubscribingPush] = useState(false);

  const pushSupported =
    typeof window !== "undefined" &&
    "Notification" in window &&
    "serviceWorker" in navigator &&
    "PushManager" in window;

  useEffect(() => {
    if (externalPrefs) {
      const confirmed = prefsManagerRef.current.setConfirmed(externalPrefs);
      setPrefs(confirmed);
      setLoadError(null);
      setLoading(false);
    }
  }, [externalPrefs]);

  const loadPushStatus = useCallback(async () => {
    if (typeof window !== "undefined") {
      setPermission("Notification" in window ? Notification.permission : "unsupported");
    }

    try {
      let currentEndpoint: string | undefined;
      if ("serviceWorker" in navigator) {
        const reg = await navigator.serviceWorker.getRegistration("/sw.js").catch(() => undefined);
        const existingSub = await reg?.pushManager?.getSubscription().catch(() => null);
        currentEndpoint = existingSub?.endpoint;
      }

      const qs = currentEndpoint ? `?endpoint=${encodeURIComponent(currentEndpoint)}` : "";
      const res = await fetch(`/api/push/subscriptions${qs}`, { cache: "no-store" });
      if (!res.ok) return;
      const data = await res.json();
      setPushConfigured(Boolean(data.configured));
      setPushConfigReason(typeof data.configurationReason === "string" ? data.configurationReason : null);
      setVapidPublicKey(data.publicKey || null);
      setDeviceCount(Number(data.count || 0));
      setThisDeviceSubscribed(Boolean(data.configured && data.subscribed && currentEndpoint));
    } catch {
      // Non-fatal
    }
  }, []);

  const loadPrefs = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const loaded = await fetchNotificationPreferences();
      const confirmed = prefsManagerRef.current.setConfirmed(loaded);
      setPrefs(confirmed);
    } catch (err: unknown) {
      const msg =
        err instanceof Error ? err.message : "Could not load notification preferences";
      setLoadError(msg);
      toast.error(msg, { id: "shop-notif-pref" });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadPushStatus();
    if (externalPrefs) return;
    loadPrefs();
  }, [externalPrefs, loadPushStatus, loadPrefs]);

  const updatePreference = (key: keyof NotificationPrefs, value: boolean) => {
    if (loading || loadError || savingKey !== null) return Promise.resolve();
    setSavingKey(key);

    return prefsManagerRef.current
      .enqueue({
        key,
        value,
        onOptimistic: (next) => {
          setPrefs(next);
        },
        onSuccess: (saved) => {
          setPrefs(saved);
          onPrefsUpdated?.(saved);
          window.dispatchEvent(new CustomEvent("yp:notification-prefs-updated", { detail: saved }));
          if (key === "soundEnabled" && saved.soundEnabled) {
            playOrderAlertChime();
          }
          toast.success("Notification preference saved", { id: "shop-notif-pref" });
        },
        onRollback: (restored, errMessage) => {
          setPrefs(restored);
          toast.error(errMessage, { id: "shop-notif-pref" });
        },
      })
      .catch(() => {})
      .finally(() => {
        if (!prefsManagerRef.current.isBusy()) {
          setSavingKey(null);
        }
      });
  };

  const handleEnableBrowserPermission = async () => {
    if (typeof window === "undefined" || !("Notification" in window)) {
      toast.error("Browser notifications are not supported on this browser.");
      return;
    }
    if (Notification.permission === "denied") {
      toast.error("Notifications are blocked in your browser site settings.");
      return;
    }

    const result = await Notification.requestPermission();
    setPermission(result);
    if (result === "granted") {
      await updatePreference("browserEnabled", true);
      toast.success("Browser notifications enabled on this device!");
      try {
        new Notification("YourPrinter Notifications Active", {
          body: "You will now receive instant alerts when paid orders arrive.",
          icon: "/logo.png",
        });
      } catch {
        // Ignore if constructor throws in restricted browser context
      }
    } else {
      toast.info("Notification permission was not granted.");
    }
  };

  const handleToggleDevicePush = async () => {
    if (!pushSupported) {
      toast.error("Background Web Push requires HTTPS and a Push-capable browser.");
      return;
    }

    setSubscribingPush(true);
    try {
      if (thisDeviceSubscribed) {
        const reg = await navigator.serviceWorker.getRegistration("/sw.js");
        const existingSub = await reg?.pushManager?.getSubscription();
        const endpoint = existingSub?.endpoint;
        if (existingSub) await existingSub.unsubscribe().catch(() => {});
        await fetch("/api/push/subscriptions", {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(endpoint ? { endpoint } : {}),
        });
        setThisDeviceSubscribed(false);
        await loadPushStatus();
        toast.success("Background push disabled for this device");
        return;
      }

      if (Notification.permission === "denied") {
        toast.error("Notification permission is blocked in your browser site settings.");
        return;
      }

      const perm =
        Notification.permission === "granted"
          ? "granted"
          : await Notification.requestPermission();
      setPermission(perm);
      if (perm !== "granted") {
        toast.error("Grant browser notification permission to enable background push.");
        return;
      }

      if (!pushConfigured || !vapidPublicKey) {
        toast.error("Server VAPID keys are not configured yet. Active-tab alerts remain available.");
        return;
      }

      const registration = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
      await navigator.serviceWorker.ready;

      let subscription = await registration.pushManager.getSubscription();
      const targetServerKey = urlBase64ToUint8Array(vapidPublicKey);
      if (subscription) {
        const existingKeyBuf = subscription.options?.applicationServerKey;
        if (existingKeyBuf) {
          const existingBytes = new Uint8Array(existingKeyBuf);
          const mismatch =
            existingBytes.length !== targetServerKey.length ||
            existingBytes.some((b, idx) => b !== targetServerKey[idx]);
          if (mismatch) {
            await subscription.unsubscribe().catch(() => {});
            subscription = null;
          }
        }
      }
      if (!subscription) {
        subscription = await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: targetServerKey,
        });
      }

      const subJson = subscription.toJSON();
      const res = await fetch("/api/push/subscriptions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          endpoint: subJson.endpoint,
          keys: {
            p256dh: subJson.keys?.p256dh,
            auth: subJson.keys?.auth,
          },
          deviceLabel: navigator.platform || "Web Device",
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "Failed to register push device");
      }

      setThisDeviceSubscribed(true);
      await loadPushStatus();
      await updatePreference("pushEnabled", true);
      toast.success("Background Web Push enabled for this device!");
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Could not update push device");
    } finally {
      setSubscribingPush(false);
    }
  };

  if (loading) {
    return (
      <div className="p-6 flex items-center justify-center text-slate-500 text-sm gap-2">
        <Loader2 className="w-4 h-4 animate-spin text-[#2A5BE9]" />
        Loading notification settings...
      </div>
    );
  }

  return (
    <div className={compact ? "space-y-4" : "space-y-5"}>
      {/* Browser Permission & Multi-Device Push Banner */}
      <div className="rounded-2xl border border-slate-200 bg-[#E9F0FF]/50 p-4 space-y-3">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-xl bg-white text-[#2A5BE9] flex items-center justify-center shrink-0 shadow-xs">
            {permission === "granted" ? (
              <CheckCircle2 className="w-5 h-5 text-emerald-600" />
            ) : permission === "denied" ? (
              <BellOff className="w-5 h-5 text-rose-500" />
            ) : (
              <Bell className="w-5 h-5" />
            )}
          </div>
          <div className="min-w-0 flex-1">
            <h3 className="text-sm font-bold text-slate-900">
              {permission === "granted"
                ? "Browser Alerts Allowed"
                : permission === "denied"
                ? "Browser Notifications Blocked"
                : permission === "unsupported"
                ? "Browser Notifications Unavailable"
                : "Enable Desktop & Mobile Browser Alerts"}
            </h3>
            <p className="text-xs text-slate-600 mt-0.5 leading-relaxed">
              {permission === "granted"
                ? "Active tabs will pop up desktop/mobile notifications for incoming orders."
                : permission === "denied"
                ? "Permission was blocked in browser settings. Re-enable notifications for this site from your browser address bar lock icon."
                : permission === "unsupported"
                ? "This browser does not support Web Notifications API. In-app Realtime alerts still work."
                : "Get immediate desktop or mobile alerts the moment a student completes payment, even while looking at another tab."}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap gap-2">
          {permission === "default" && (
            <button
              type="button"
              onClick={handleEnableBrowserPermission}
              className="min-h-[44px] px-4 py-2 bg-[#2A5BE9] hover:bg-[#1f4cd9] text-white font-bold text-xs rounded-xl transition-colors shadow-xs"
            >
              Enable Notifications
            </button>
          )}

          {pushConfigured && pushSupported && (
            <button
              type="button"
              disabled={subscribingPush}
              onClick={handleToggleDevicePush}
              className={`min-h-[44px] px-4 py-2 rounded-xl font-bold text-xs flex items-center gap-2 border transition-colors ${
                thisDeviceSubscribed
                  ? "bg-white border-rose-200 text-rose-600 hover:bg-rose-50"
                  : "bg-white border-[#A5B4DE] text-[#2A5BE9] hover:bg-[#E9F0FF]"
              }`}
            >
              <Smartphone className="w-4 h-4" />
              {subscribingPush
                ? "Updating device..."
                : thisDeviceSubscribed
                ? "Disable Background Push on This Device"
                : "Enable Background Push (Tab Closed)"}
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-[11px] font-medium text-slate-500">
          {pushConfigured ? (
            <>
              <span>Active registered push devices: <strong>{deviceCount}</strong></span>
              {thisDeviceSubscribed ? (
                <span className="inline-flex items-center gap-1 text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-full">
                  <CheckCircle2 className="w-3 h-3" />
                  Background push enabled
                </span>
              ) : !pushSupported ? (
                <span className="inline-flex items-center gap-1 text-slate-600 bg-slate-100 border border-slate-200 px-2 py-0.5 rounded-full">
                  This device/browser does not support background push
                </span>
              ) : null}
            </>
          ) : (
            <span className="inline-flex items-center gap-1 text-amber-800 bg-amber-50 border border-amber-200 px-2.5 py-1 rounded-xl">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              <span>
                Background push is not configured{pushConfigReason ? ` (${pushConfigReason})` : ""}. Active-tab browser alerts remain available.
              </span>
            </span>
          )}
        </div>
      </div>

      {loadError && (
        <div className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 flex items-center justify-between gap-3 text-xs text-rose-700">
          <span>{loadError}</span>
          <button
            type="button"
            onClick={() => loadPrefs()}
            className="font-bold underline shrink-0"
          >
            Retry
          </button>
        </div>
      )}

      {/* Preference Switches */}
      <div className="divide-y divide-slate-100 rounded-2xl border border-slate-200 bg-white">
        {savingKey && (
          <div className="px-4 py-2 bg-slate-50/70 text-[11px] font-semibold text-[#2A5BE9] flex items-center gap-1.5">
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
            Saving preference...
          </div>
        )}
        {[
          {
            key: "browserEnabled" as const,
            label: "Browser Notifications (Open Tab)",
            desc: "Show OS banner notifications while dashboard tab is open",
          },
          {
            key: "pushEnabled" as const,
            label: "Background Web Push (Tab Closed)",
            desc: "Deliver push alerts across registered devices when offline/closed",
          },
          {
            key: "notifyNewOrder" as const,
            label: "New Order Notifications",
            desc: "Alert immediately when a student payment confirms an order",
          },
          {
            key: "notifyOrderStatus" as const,
            label: "Order Status Updates",
            desc: "Notify teammates when orders move across printing, ready, or disputes",
          },
          {
            key: "soundEnabled" as const,
            label: "Notification Sound Chime",
            desc: "Play a subtle tone on incoming orders after browser interaction",
            icon: Volume2,
          },
        ].map((item) => {
          const isPushToggleBlocked = item.key === "pushEnabled" && !pushConfigured;
          const checked = isPushToggleBlocked ? false : prefs[item.key];
          const busy = savingKey === item.key;
          const controlsDisabled =
            loading || Boolean(loadError) || savingKey !== null || isPushToggleBlocked;
          return (
            <div key={item.key} className="p-4 flex items-center justify-between gap-4">
              <div className="min-w-0">
                <p className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
                  {item.icon && <item.icon className="w-4 h-4 text-[#2A5BE9]" />}
                  {item.label}
                </p>
                <p className="text-xs text-slate-500 mt-0.5">
                  {isPushToggleBlocked
                    ? "Background push is not configured on the server yet. Active-tab alerts remain available."
                    : item.desc}
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={checked}
                aria-busy={busy}
                aria-label={item.label}
                disabled={controlsDisabled}
                onClick={() => updatePreference(item.key, !checked)}
                className={`relative w-12 h-7 min-h-[28px] shrink-0 rounded-full transition-colors p-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2A5BE9] ${
                  checked ? "bg-[#2A5BE9]" : "bg-slate-300"
                } ${controlsDisabled ? "opacity-60 cursor-not-allowed" : ""}`}
              >
                <span
                  className={`block w-5 h-5 rounded-full bg-white shadow-xs transition-transform ${
                    checked ? "translate-x-5" : "translate-x-0"
                  }`}
                />
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
