"use client";

import React, { useCallback, useEffect, useState } from "react";
import { AlertTriangle, Bell, BellOff, CheckCircle2, Smartphone } from "lucide-react";
import { toast } from "sonner";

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

interface PushDeviceManagerProps {
  onBrowserPermissionGranted?: () => Promise<void> | void;
  onPushSubscribed?: () => Promise<void> | void;
  onStatusChange?: (status: { configured: boolean; subscribed: boolean; count: number }) => void;
  compact?: boolean;
}

export default function PushDeviceManager({
  onBrowserPermissionGranted,
  onPushSubscribed,
  onStatusChange,
  compact = false,
}: PushDeviceManagerProps) {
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
      const configured = Boolean(data.configured);
      const count = Number(data.count || 0);
      const subscribed = Boolean(configured && data.subscribed && currentEndpoint);

      setPushConfigured(configured);
      setPushConfigReason(
        typeof data.configurationReason === "string" ? data.configurationReason : null
      );
      setVapidPublicKey(data.publicKey || null);
      setDeviceCount(count);
      setThisDeviceSubscribed(subscribed);
      onStatusChange?.({ configured, subscribed, count });
    } catch {
      // Non-fatal
    }
  }, [onStatusChange]);

  useEffect(() => {
    loadPushStatus();
  }, [loadPushStatus]);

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
      await onBrowserPermissionGranted?.();
      toast.success("Browser notifications enabled on this device!");
      try {
        new Notification("YourPrinter Notifications Active", {
          body: "You will now receive instant alerts for your print orders.",
          icon: "/icons/icon-192.png",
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
        const delRes = await fetch("/api/push/subscriptions", {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(endpoint ? { endpoint } : {}),
        });
        if (!delRes.ok) {
          throw new Error("Failed to remove push subscription");
        }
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
        toast.error("Background push is not configured on the server yet.");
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
      await onPushSubscribed?.();
      toast.success("Background Web Push enabled for this device!");
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Could not update push device");
    } finally {
      setSubscribingPush(false);
    }
  };

  return (
    <div
      className={`rounded-2xl border border-slate-200 bg-[#E9F0FF]/50 ${
        compact ? "p-3.5 space-y-2.5" : "p-4 space-y-3"
      }`}
    >
      <div className="flex items-start gap-3">
        <div className="w-9 h-9 rounded-xl bg-white text-[#2A5BE9] flex items-center justify-center shrink-0 shadow-xs">
          {permission === "granted" ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-600" />
          ) : permission === "denied" ? (
            <BellOff className="w-4 h-4 text-rose-500" />
          ) : (
            <Bell className="w-4 h-4" />
          )}
        </div>
        <div className="min-w-0 flex-1">
          <h4 className="text-xs sm:text-sm font-bold text-slate-900">
            {permission === "granted"
              ? "Browser Alerts Allowed"
              : permission === "denied"
              ? "Browser Notifications Blocked"
              : permission === "unsupported"
              ? "Browser Notifications Unavailable"
              : "Enable Browser & Device Alerts"}
          </h4>
          <p className="text-[11px] sm:text-xs text-slate-600 mt-0.5 leading-relaxed">
            {permission === "granted"
              ? "Active tabs will show instant alerts for order updates."
              : permission === "denied"
              ? "Blocked in browser settings. Re-enable notifications from your browser address bar."
              : permission === "unsupported"
              ? "This browser does not support Web Notifications. In-app live updates still work."
              : "Get instant desktop or mobile alerts when payments confirm or orders update."}
          </p>
        </div>
      </div>

      <div className="flex flex-wrap gap-2">
        {permission === "default" && (
          <button
            type="button"
            onClick={handleEnableBrowserPermission}
            className="min-h-[44px] px-3.5 py-2 bg-[#2A5BE9] hover:bg-[#1f4cd9] text-white font-bold text-xs rounded-xl transition-colors shadow-xs"
          >
            Enable Browser Notifications
          </button>
        )}

        {pushConfigured && pushSupported && (
          <button
            type="button"
            disabled={subscribingPush}
            onClick={handleToggleDevicePush}
            className={`min-h-[44px] px-3.5 py-2 rounded-xl font-bold text-xs flex items-center gap-2 border transition-colors ${
              thisDeviceSubscribed
                ? "bg-white border-rose-200 text-rose-600 hover:bg-rose-50"
                : "bg-white border-[#A5B4DE] text-[#2A5BE9] hover:bg-[#E9F0FF]"
            }`}
          >
            <Smartphone className="w-4 h-4 shrink-0" />
            <span>
              {subscribingPush
                ? "Updating device..."
                : thisDeviceSubscribed
                ? "Disable Background Push"
                : "Enable Background Push (Tab Closed)"}
            </span>
          </button>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2 text-[11px] font-medium text-slate-500">
        {pushConfigured ? (
          <>
            <span>
              Active registered push devices: <strong>{deviceCount}</strong>
            </span>
            {thisDeviceSubscribed ? (
              <span className="inline-flex items-center gap-1 text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-full">
                <CheckCircle2 className="w-3 h-3" />
                Background push enabled
              </span>
            ) : !pushSupported ? (
              <span className="inline-flex items-center gap-1 text-slate-600 bg-slate-100 border border-slate-200 px-2 py-0.5 rounded-full">
                This device/browser does not support background push (on iPhone, install to Home Screen first)
              </span>
            ) : null}
          </>
        ) : (
          <span className="inline-flex items-center gap-1.5 text-amber-800 bg-amber-50 border border-amber-200 px-2.5 py-1 rounded-xl">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            <span>
              Background push is not configured{pushConfigReason ? ` (${pushConfigReason})` : ""}. Active-tab browser alerts remain available.
            </span>
          </span>
        )}
      </div>
    </div>
  );
}
