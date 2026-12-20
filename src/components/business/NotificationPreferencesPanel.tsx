"use client";

import React, { useEffect, useState, useCallback } from "react";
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

export interface NotificationPrefs {
  browserEnabled: boolean;
  pushEnabled: boolean;
  notifyNewOrder: boolean;
  notifyOrderStatus: boolean;
  soundEnabled: boolean;
}

export const DEFAULT_PREFS: NotificationPrefs = {
  browserEnabled: true,
  pushEnabled: true,
  notifyNewOrder: true,
  notifyOrderStatus: true,
  soundEnabled: true,
};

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
  const [savingKey, setSavingKey] = useState<string | null>(null);

  const [permission, setPermission] = useState<NotificationPermission | "unsupported">("default");
  const [pushConfigured, setPushConfigured] = useState(false);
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
      setPrefs(externalPrefs);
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
      const res = await fetch(`/api/push/subscriptions${qs}`);
      if (!res.ok) return;
      const data = await res.json();
      setPushConfigured(Boolean(data.configured));
      setVapidPublicKey(data.publicKey || null);
      setDeviceCount(Number(data.count || 0));
      setThisDeviceSubscribed(Boolean(data.subscribed && currentEndpoint));
    } catch {
      // Non-fatal
    }
  }, []);

  useEffect(() => {
    loadPushStatus();
    if (externalPrefs) return;

    fetch("/api/notifications/preferences")
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data?.preferences) {
          setPrefs(data.preferences);
        }
      })
      .finally(() => setLoading(false));
  }, [externalPrefs, loadPushStatus]);

  const updatePreference = async (key: keyof NotificationPrefs, value: boolean) => {
    const next = { ...prefs, [key]: value };
    setPrefs(next);
    setSavingKey(key);
    try {
      const res = await fetch("/api/notifications/preferences", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ [key]: value }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "Failed to update preference");
      }
      const saved = data.preferences || next;
      setPrefs(saved);
      onPrefsUpdated?.(saved);
      window.dispatchEvent(new CustomEvent("yp:notification-prefs-updated", { detail: saved }));
      if (key === "soundEnabled" && value) {
        playOrderAlertChime();
      }
      toast.success("Notification preference saved");
    } catch (err: unknown) {
      setPrefs(prefs);
      toast.error(err instanceof Error ? err.message : "Could not save preference");
    } finally {
      setSavingKey(null);
    }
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
      if (!subscription) {
        subscription = await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(vapidPublicKey),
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

          {pushSupported && (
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
          <span>Active registered push devices: <strong>{deviceCount}</strong></span>
          {!pushConfigured && (
            <span className="inline-flex items-center gap-1 text-amber-700 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-full">
              <AlertTriangle className="w-3 h-3" />
              Server VAPID keys not set (background closed-tab push inactive; live in-app + browser alerts active)
            </span>
          )}
        </div>
      </div>

      {/* Preference Switches */}
      <div className="divide-y divide-slate-100 rounded-2xl border border-slate-200 bg-white">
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
          const checked = prefs[item.key];
          const busy = savingKey === item.key;
          return (
            <div key={item.key} className="p-4 flex items-center justify-between gap-4">
              <div className="min-w-0">
                <p className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
                  {item.icon && <item.icon className="w-4 h-4 text-[#2A5BE9]" />}
                  {item.label}
                </p>
                <p className="text-xs text-slate-500 mt-0.5">{item.desc}</p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={checked}
                aria-label={item.label}
                disabled={busy}
                onClick={() => updatePreference(item.key, !checked)}
                className={`relative w-12 h-7 min-h-[28px] shrink-0 rounded-full transition-colors p-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2A5BE9] ${
                  checked ? "bg-[#2A5BE9]" : "bg-slate-300"
                }`}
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
