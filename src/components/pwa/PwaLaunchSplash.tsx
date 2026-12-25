"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { RefreshCw, WifiOff } from "lucide-react";
import { fetchWithTimeout, getNetworkErrorMessage, isAbortError } from "@/lib/net/fetch-with-timeout";

const MIN_SPLASH_MS = 450;

export default function PwaLaunchSplash() {
  const router = useRouter();
  const [fadingOut, setFadingOut] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isOffline, setIsOffline] = useState(false);
  const mountedRef = useRef(true);
  const abortRef = useRef<AbortController | null>(null);

  const resolveLaunch = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    if (typeof navigator !== "undefined" && !navigator.onLine) {
      setIsOffline(true);
      setErrorMsg("You appear to be offline. Reconnect to continue.");
      return;
    }

    setIsOffline(false);
    setErrorMsg(null);
    const startedAt = Date.now();

    try {
      const res = await fetchWithTimeout("/api/auth/launch-target", {
        cache: "no-store",
        signal: controller.signal,
        timeoutMs: 8_000,
        timeoutMessage: "Connection timed out while checking your session.",
      });
      const data = await res.json().catch(() => ({}));
      if (!mountedRef.current || controller.signal.aborted) return;

      if (!res.ok || typeof data.targetPath !== "string") {
        throw new Error(data.error || "Unable to verify session. Please retry.");
      }

      const elapsed = Date.now() - startedAt;
      const waitMs = Math.max(0, MIN_SPLASH_MS - elapsed);
      if (waitMs > 0) {
        await new Promise((r) => setTimeout(r, waitMs));
      }
      if (!mountedRef.current || controller.signal.aborted) return;

      setFadingOut(true);
      setTimeout(() => {
        if (mountedRef.current) {
          router.replace(data.targetPath);
        }
      }, 180);
    } catch (err: unknown) {
      if (isAbortError(err) || !mountedRef.current) return;
      const offlineNow = typeof navigator !== "undefined" && !navigator.onLine;
      setIsOffline(offlineNow);
      setErrorMsg(getNetworkErrorMessage(err, "Unable to launch right now. Please retry."));
    }
  }, [router]);

  useEffect(() => {
    mountedRef.current = true;
    resolveLaunch();

    const onOnline = () => {
      if (mountedRef.current) resolveLaunch();
    };
    window.addEventListener("online", onOnline);

    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
      window.removeEventListener("online", onOnline);
    };
  }, [resolveLaunch]);

  return (
    <main
      aria-label="YourPrinter Launch"
      className={`min-h-[100dvh] w-full bg-[#E9F0FF] flex flex-col items-center justify-center pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] px-6 transition-opacity duration-200 ${
        fadingOut ? "opacity-0" : "opacity-100"
      }`}
    >
      <div className="w-full max-w-[320px] flex flex-col items-center justify-center">
        <Image
          src="/splash-launch.jpg"
          alt="YourPrinter"
          width={458}
          height={1024}
          priority
          className="w-full max-h-[70dvh] h-auto object-contain select-none pointer-events-none"
        />

        {errorMsg && (
          <div className="mt-4 w-full rounded-2xl bg-white/95 border border-slate-200/80 p-4 shadow-sm text-center space-y-3">
            <div className="flex items-center justify-center gap-2 text-xs font-bold text-slate-700">
              {isOffline && <WifiOff className="w-4 h-4 text-amber-600 shrink-0" />}
              <span>{errorMsg}</span>
            </div>
            <div className="flex flex-col gap-2">
              <button
                type="button"
                onClick={() => resolveLaunch()}
                className="w-full min-h-[44px] rounded-xl bg-[#2A5BE9] hover:bg-[#1f4cd9] text-white text-xs font-bold inline-flex items-center justify-center gap-2 transition-colors"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Retry
              </button>
              <button
                type="button"
                onClick={() => router.replace("/auth/login")}
                className="w-full min-h-[40px] rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold transition-colors"
              >
                Go to Login
              </button>
            </div>
          </div>
        )}
      </div>
    </main>
  );
}
