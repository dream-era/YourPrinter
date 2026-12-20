"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  Bell,
  CheckCheck,
  X,
  FileText,
  IndianRupee,
  Settings2,
  ExternalLink,
  RefreshCw,
} from "lucide-react";
import { toast } from "sonner";
import { createClient } from "@/lib/supabase/client";
import NotificationPreferencesPanel, {
  DEFAULT_PREFS,
  playOrderAlertChime,
  type NotificationPrefs,
} from "./NotificationPreferencesPanel";

export interface ShopNotificationRecord {
  id: string;
  user_id: string;
  order_id: string | null;
  type: string;
  title: string;
  body: string | null;
  data: Record<string, any> | null;
  read_at: string | null;
  created_at: string;
}

export default function BusinessNotificationCenter({
  shopId,
  variant = "icon",
}: {
  shopId: string;
  variant?: "icon" | "sidebar";
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<"alerts" | "preferences">("alerts");
  const [notifications, setNotifications] = useState<ShopNotificationRecord[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [actorUserId, setActorUserId] = useState<string | null>(null);
  const [authType, setAuthType] = useState<"supabase" | "staff_pin" | null>(null);
  const [loading, setLoading] = useState(true);
  const [prefs, setPrefs] = useState<NotificationPrefs>(DEFAULT_PREFS);
  const [permissionState, setPermissionState] = useState<string>("granted");

  const seenIdsRef = useRef<Set<string>>(new Set());
  const initialLoadDoneRef = useRef(false);
  const hasInteractedRef = useRef(false);
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;

  useEffect(() => {
    if (typeof window !== "undefined" && "Notification" in window) {
      setPermissionState(Notification.permission);
    }
    const markInteracted = () => {
      hasInteractedRef.current = true;
    };
    window.addEventListener("pointerdown", markInteracted, { once: true });
    window.addEventListener("keydown", markInteracted, { once: true });
    return () => {
      window.removeEventListener("pointerdown", markInteracted);
      window.removeEventListener("keydown", markInteracted);
    };
  }, []);

  useEffect(() => {
    const onPrefsUpdated = (e: Event) => {
      const detail = (e as CustomEvent<NotificationPrefs>).detail;
      if (detail) setPrefs(detail);
    };
    window.addEventListener("yp:notification-prefs-updated", onPrefsUpdated);
    return () => window.removeEventListener("yp:notification-prefs-updated", onPrefsUpdated);
  }, []);

  useEffect(() => {
    const onEscape = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    if (open) window.addEventListener("keydown", onEscape);
    return () => window.removeEventListener("keydown", onEscape);
  }, [open]);

  const navigateToOrder = useCallback(
    (orderId?: string | null, fallbackUrl?: string) => {
      setOpen(false);
      if (orderId) {
        window.dispatchEvent(new CustomEvent("yp:open-order", { detail: { orderId } }));
        router.push(`/shop/orders?orderId=${orderId}`);
        return;
      }
      router.push(fallbackUrl || "/shop/orders");
    },
    [router]
  );

  const announceIncomingNotification = useCallback(
    (item: ShopNotificationRecord) => {
      if (seenIdsRef.current.has(item.id)) return;
      seenIdsRef.current.add(item.id);

      const currentPrefs = prefsRef.current;
      if (item.type === "new_order" && !currentPrefs.notifyNewOrder) return;
      if (item.type !== "new_order" && !currentPrefs.notifyOrderStatus) return;

      const orderId = item.order_id || item.data?.orderId || null;

      toast.info(item.title, {
        description: item.body || "Tap View Order to inspect details.",
        duration: 8000,
        action: orderId
          ? {
              label: "View Order",
              onClick: () => navigateToOrder(orderId, item.data?.url),
            }
          : undefined,
      });

      if (currentPrefs.soundEnabled && hasInteractedRef.current) {
        playOrderAlertChime();
      }

      if (
        currentPrefs.browserEnabled &&
        typeof window !== "undefined" &&
        "Notification" in window &&
        Notification.permission === "granted"
      ) {
        try {
          const browserNotif = new Notification(item.title, {
            body: item.body || "A new order has arrived at your shop.",
            icon: "/logo.png",
            tag: item.id,
          });
          browserNotif.onclick = () => {
            window.focus();
            browserNotif.close();
            navigateToOrder(orderId, item.data?.url);
          };
        } catch {
          // Some mobile browsers require ServiceWorkerRegistration.showNotification instead of constructor
        }
      }
    },
    [navigateToOrder]
  );

  const fetchNotifications = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      try {
        const res = await fetch("/api/notifications?limit=30");
        if (!res.ok) return;
        const data = await res.json();
        const rows: ShopNotificationRecord[] = data.notifications || [];

        if (!initialLoadDoneRef.current) {
          rows.forEach((r) => seenIdsRef.current.add(r.id));
          initialLoadDoneRef.current = true;
        } else {
          for (const r of rows) {
            if (!r.read_at && !seenIdsRef.current.has(r.id)) {
              announceIncomingNotification(r);
            }
          }
        }

        setNotifications(rows);
        setUnreadCount(Number(data.unreadCount ?? rows.filter((r) => !r.read_at).length));
        if (data.actorUserId) setActorUserId(data.actorUserId);
        if (data.authType) setAuthType(data.authType);
      } catch {
        // Non-fatal
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [announceIncomingNotification]
  );

  // Initial load + notification preferences
  useEffect(() => {
    fetchNotifications();
    fetch("/api/notifications/preferences")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d?.preferences) setPrefs(d.preferences);
      })
      .catch(() => {});
  }, [fetchNotifications, shopId]);

  // Refetch on tab focus or network reconnect so missed notifications are recovered
  useEffect(() => {
    const handleRecover = () => {
      if (document.visibilityState === "visible") {
        fetchNotifications(true);
      }
    };
    window.addEventListener("online", () => fetchNotifications(true));
    document.addEventListener("visibilitychange", handleRecover);
    return () => {
      document.removeEventListener("visibilitychange", handleRecover);
    };
  }, [fetchNotifications]);

  // Supabase Realtime subscription scoped to actorUserId + polling fallback
  useEffect(() => {
    if (!actorUserId) return;

    const supabase = createClient();
    const channel =
      authType === "supabase"
        ? supabase
            .channel(`business_notifications_${actorUserId}`)
            .on(
              "postgres_changes",
              {
                event: "INSERT",
                schema: "public",
                table: "notifications",
                filter: `user_id=eq.${actorUserId}`,
              },
              (payload) => {
                const inserted = payload.new as ShopNotificationRecord;
                if (!inserted?.id) return;
                setNotifications((prev) => {
                  if (prev.some((n) => n.id === inserted.id)) return prev;
                  return [inserted, ...prev].slice(0, 50);
                });
                if (!inserted.read_at) {
                  setUnreadCount((c) => c + 1);
                  announceIncomingNotification(inserted);
                }
              }
            )
            .on(
              "postgres_changes",
              {
                event: "UPDATE",
                schema: "public",
                table: "notifications",
                filter: `user_id=eq.${actorUserId}`,
              },
              () => {
                fetchNotifications(true);
              }
            )
            .subscribe((status) => {
              if (status === "SUBSCRIBED") {
                fetchNotifications(true);
              }
            })
        : null;

    // PIN staff sessions use faster REST polling since they don't carry a Supabase Auth JWT
    const pollMs = authType === "staff_pin" ? 8000 : 35000;
    const intervalId = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      fetchNotifications(true);
    }, pollMs);

    const onVisibility = () => {
      if (typeof document !== "undefined" && !document.hidden) {
        fetchNotifications(true);
      }
    };
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      clearInterval(intervalId);
      document.removeEventListener("visibilitychange", onVisibility);
      if (channel) supabase.removeChannel(channel);
    };
  }, [actorUserId, authType, announceIncomingNotification, fetchNotifications]);

  const markAsRead = async (ids: string[]) => {
    if (ids.length === 0) return;
    setNotifications((prev) =>
      prev.map((n) => (ids.includes(n.id) ? { ...n, read_at: n.read_at || new Date().toISOString() } : n))
    );
    setUnreadCount((prev) => Math.max(0, prev - ids.length));

    await fetch("/api/notifications", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ notificationIds: ids }),
    }).catch(() => {});
  };

  const markAllRead = async () => {
    const now = new Date().toISOString();
    setNotifications((prev) => prev.map((n) => ({ ...n, read_at: n.read_at || now })));
    setUnreadCount(0);

    await fetch("/api/notifications", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ markAll: true }),
    }).catch(() => {});
  };

  const handleEnableQuickPermission = async () => {
    if (typeof window === "undefined" || !("Notification" in window)) return;
    const res = await Notification.requestPermission();
    setPermissionState(res);
    if (res === "granted") {
      toast.success("Browser notifications enabled!");
    }
  };

  const formatRelTime = (iso: string) => {
    const diffSec = Math.floor((Date.now() - new Date(iso).getTime()) / 1000);
    if (diffSec < 60) return "Just now";
    if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
    if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
    return new Date(iso).toLocaleDateString();
  };

  return (
    <div className="relative">
      {variant === "sidebar" ? (
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          aria-label={`Notifications (${unreadCount} unread)`}
          className="w-full flex items-center justify-between px-4 min-h-[44px] py-2.5 rounded-2xl text-[14px] font-semibold text-slate-700 hover:bg-slate-50 transition-colors border border-slate-200/80 bg-white"
        >
          <span className="flex items-center gap-3">
            <Bell className="w-5 h-5 text-[#2A5BE9]" />
            <span>Notifications</span>
          </span>
          {unreadCount > 0 && (
            <span className="px-2 py-0.5 rounded-full bg-[#2A5BE9] text-white text-[11px] font-black">
              {unreadCount}
            </span>
          )}
        </button>
      ) : (
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          aria-label={`Notifications (${unreadCount} unread)`}
          className="relative min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl bg-slate-50 hover:bg-slate-100 text-slate-700 border border-slate-200/80 transition-colors"
        >
          <Bell className="w-5 h-5" />
          {unreadCount > 0 && (
            <span className="absolute -top-1 -right-1 min-w-[20px] h-5 px-1 rounded-full bg-[#2A5BE9] text-white text-[10px] font-black flex items-center justify-center shadow-xs">
              {unreadCount > 99 ? "99+" : unreadCount}
            </span>
          )}
        </button>
      )}

      {open && (
        <>
          <div
            className="fixed inset-0 bg-slate-900/35 backdrop-blur-xs z-40"
            onClick={() => setOpen(false)}
          />

          {/* Responsive Notification Panel: Full sheet on mobile, Side drawer/panel on tablet & desktop */}
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Notification center"
            className="fixed inset-x-0 bottom-0 top-12 md:top-4 md:bottom-4 md:right-4 md:left-auto md:w-[420px] bg-white rounded-t-3xl md:rounded-3xl border border-slate-200 shadow-2xl z-50 flex flex-col overflow-hidden"
          >
            {/* Header */}
            <div className="px-4 py-3.5 border-b border-slate-100 flex items-center justify-between gap-2 bg-white shrink-0">
              <div className="flex items-center gap-2">
                <Bell className="w-5 h-5 text-[#2A5BE9]" />
                <h2 className="font-black text-base text-slate-900">Notifications</h2>
                {unreadCount > 0 && (
                  <span className="px-2 py-0.5 rounded-full bg-[#E9F0FF] text-[#2A5BE9] text-xs font-black">
                    {unreadCount} new
                  </span>
                )}
              </div>

              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => fetchNotifications()}
                  aria-label="Refresh notifications"
                  className="min-w-[40px] min-h-[40px] flex items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100"
                >
                  <RefreshCw className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} />
                </button>
                <button
                  type="button"
                  onClick={() => setOpen(false)}
                  aria-label="Close notification center"
                  className="min-w-[40px] min-h-[40px] flex items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            {/* Sub-tabs */}
            <div className="px-4 py-2 border-b border-slate-100 flex items-center justify-between gap-2 bg-slate-50/70 shrink-0">
              <div className="flex bg-slate-200/70 p-1 rounded-xl">
                <button
                  type="button"
                  onClick={() => setTab("alerts")}
                  className={`min-h-[34px] px-3 rounded-lg text-xs font-bold transition-all ${
                    tab === "alerts" ? "bg-white text-[#2A5BE9] shadow-xs" : "text-slate-600"
                  }`}
                >
                  Feed
                </button>
                <button
                  type="button"
                  onClick={() => setTab("preferences")}
                  className={`min-h-[34px] px-3 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-all ${
                    tab === "preferences" ? "bg-white text-[#2A5BE9] shadow-xs" : "text-slate-600"
                  }`}
                >
                  <Settings2 className="w-3.5 h-3.5" />
                  Settings
                </button>
              </div>

              {tab === "alerts" && unreadCount > 0 && (
                <button
                  type="button"
                  onClick={markAllRead}
                  className="min-h-[36px] px-2.5 text-xs font-bold text-[#2A5BE9] hover:bg-[#E9F0FF] rounded-lg flex items-center gap-1"
                >
                  <CheckCheck className="w-4 h-4" />
                  Mark all read
                </button>
              )}
            </div>

            {/* Browser Permission Prompt (only shown when permission is 'default') */}
            {tab === "alerts" && permissionState === "default" && (
              <div className="mx-4 mt-3 p-3 rounded-2xl bg-[#E9F0FF] border border-[#A5B4DE]/60 flex items-center justify-between gap-3 shrink-0">
                <div className="min-w-0">
                  <p className="text-xs font-bold text-slate-900">Get instant order popups</p>
                  <p className="text-[11px] text-slate-600">
                    Enable browser notifications so new paid orders alert this device immediately.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleEnableQuickPermission}
                  className="min-h-[38px] px-3 py-1.5 bg-[#2A5BE9] text-white text-xs font-bold rounded-xl shrink-0 hover:bg-[#1f4cd9]"
                >
                  Enable
                </button>
              </div>
            )}

            {/* Panel Body */}
            <div className="flex-1 overflow-y-auto p-4 space-y-2.5">
              {tab === "preferences" ? (
                <NotificationPreferencesPanel
                  compact
                  externalPrefs={prefs}
                  onPrefsUpdated={(next) => setPrefs(next)}
                />
              ) : notifications.length === 0 ? (
                <div className="py-16 text-center space-y-2">
                  <Bell className="w-10 h-10 text-slate-300 mx-auto" />
                  <p className="text-sm font-bold text-slate-700">No notifications yet</p>
                  <p className="text-xs text-slate-500 max-w-xs mx-auto">
                    Confirmed paid orders and shop updates will appear here in real time.
                  </p>
                </div>
              ) : (
                notifications.map((n) => {
                  const isUnread = !n.read_at;
                  const meta = n.data || {};
                  const orderId = n.order_id || meta.orderId;
                  return (
                    <div
                      key={n.id}
                      className={`rounded-2xl p-3.5 border transition-colors ${
                        isUnread
                          ? "bg-[#E9F0FF]/55 border-[#A5B4DE]"
                          : "bg-white border-slate-200/80 hover:bg-slate-50"
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            if (isUnread) markAsRead([n.id]);
                            navigateToOrder(orderId, meta.url);
                          }}
                          className="text-left flex-1 min-w-0"
                        >
                          <div className="flex items-center gap-2">
                            {isUnread && (
                              <span className="w-2 h-2 rounded-full bg-[#2A5BE9] shrink-0" />
                            )}
                            <p className="text-sm font-bold text-slate-900 truncate">{n.title}</p>
                          </div>
                          {n.body && (
                            <p className="text-xs text-slate-600 mt-1 leading-relaxed">{n.body}</p>
                          )}

                          {meta.orderNumber && (
                            <div className="mt-2 grid grid-cols-2 gap-1.5 bg-white/80 rounded-xl p-2 border border-slate-200/60 text-[11px] text-slate-600">
                              <span className="font-bold text-slate-800 truncate">
                                #{meta.orderNumber}
                              </span>
                              <span className="text-right font-bold text-emerald-700 capitalize">
                                {meta.paymentStatus || "paid"}
                              </span>
                              {meta.documentName && (
                                <span className="col-span-2 flex items-center gap-1 truncate text-slate-700">
                                  <FileText className="w-3 h-3 shrink-0 text-[#4B74E5]" />
                                  {meta.documentName} ({meta.pageCount || 1}p × {meta.copies || 1})
                                </span>
                              )}
                              {typeof meta.amountPaise === "number" && (
                                <span className="col-span-2 flex items-center gap-1 font-bold text-slate-900">
                                  <IndianRupee className="w-3 h-3 text-[#2A5BE9]" />
                                  {(meta.amountPaise / 100).toFixed(2)}
                                </span>
                              )}
                            </div>
                          )}
                        </button>

                        <span className="text-[11px] font-medium text-slate-400 shrink-0">
                          {formatRelTime(n.created_at)}
                        </span>
                      </div>

                      <div className="mt-2.5 flex items-center justify-between gap-2">
                        {orderId ? (
                          <button
                            type="button"
                            onClick={() => {
                              if (isUnread) markAsRead([n.id]);
                              navigateToOrder(orderId, meta.url);
                            }}
                            className="min-h-[36px] px-3 rounded-xl bg-[#2A5BE9] hover:bg-[#1f4cd9] text-white text-xs font-bold inline-flex items-center gap-1"
                          >
                            View Order
                            <ExternalLink className="w-3 h-3" />
                          </button>
                        ) : (
                          <span />
                        )}

                        {isUnread && (
                          <button
                            type="button"
                            onClick={() => markAsRead([n.id])}
                            className="min-h-[36px] px-2.5 text-xs font-semibold text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-lg"
                          >
                            Mark read
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
