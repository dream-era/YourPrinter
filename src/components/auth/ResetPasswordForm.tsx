"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { AuthContainer } from "./AuthContainer";
import { motion, AnimatePresence } from "framer-motion";
import { Eye, EyeOff, AlertTriangle, CheckCircle2, ArrowLeft } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { useRouter } from "next/navigation";

type RecoveryStage = "verifying" | "ready" | "invalid" | "updated";

const AUTH_OPERATION_TIMEOUT_MS = 10000;

async function withAuthTimeout<T>(
  promise: Promise<T>,
  timeoutMessage: string,
  timeoutMs = AUTH_OPERATION_TIMEOUT_MS
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(timeoutMessage)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export function ResetPasswordForm() {
  const [stage, setStage] = useState<RecoveryStage>("verifying");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [recoveryError, setRecoveryError] = useState<string | null>(null);
  const [canRetryVerify, setCanRetryVerify] = useState(false);
  const [verifyAttempt, setVerifyAttempt] = useState(0);
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const router = useRouter();
  const supabase = createClient();

  useEffect(() => {
    let active = true;
    setStage("verifying");
    setCanRetryVerify(false);

    async function establishRecoverySession() {
      try {
        const searchParams = new URLSearchParams(window.location.search);
        const hashRaw = window.location.hash.startsWith("#")
          ? window.location.hash.slice(1)
          : window.location.hash;
        const hashParams = new URLSearchParams(hashRaw);

        const urlError = searchParams.get("error") || hashParams.get("error");
        const errorCode = searchParams.get("error_code") || hashParams.get("error_code");
        const errorDesc = searchParams.get("error_description") || hashParams.get("error_description");

        if (urlError || errorCode) {
          if (typeof window !== "undefined") {
            window.history.replaceState({}, "", "/auth/reset-password");
          }
          if (active) {
            setRecoveryError(mapRecoveryError(errorDesc || errorCode || urlError || ""));
            setCanRetryVerify(urlError === "recovery_verification_timeout");
            setStage("invalid");
          }
          return;
        }

        const code = searchParams.get("code");
        const tokenHash = searchParams.get("token_hash");
        const type = searchParams.get("type") || hashParams.get("type");
        const accessToken = hashParams.get("access_token");
        const refreshToken = hashParams.get("refresh_token");

        // Strip tokens/codes from URL immediately so recovery credentials never linger in browser history
        if (code || tokenHash || accessToken || refreshToken) {
          window.history.replaceState({}, "", "/auth/reset-password");
        }

        // 1. PKCE recovery link (?code=...)
        if (code) {
          const { data, error: exchangeErr } = await withAuthTimeout(
            supabase.auth.exchangeCodeForSession(code),
            "Verification timed out while validating your reset link."
          );
          if (exchangeErr || !data?.session) {
            if (active) {
              setRecoveryError(
                mapRecoveryError(exchangeErr?.message || "Invalid or expired password reset link.")
              );
              setStage("invalid");
            }
            return;
          }
          if (active) {
            setStage("ready");
          }
          return;
        }

        // 2. Token-hash recovery link (?token_hash=...&type=recovery)
        if (tokenHash && type === "recovery") {
          const { data, error: verifyErr } = await withAuthTimeout(
            supabase.auth.verifyOtp({
              token_hash: tokenHash,
              type: "recovery",
            }),
            "Verification timed out while checking your reset token."
          );
          if (verifyErr || !data?.session) {
            if (active) {
              setRecoveryError(
                mapRecoveryError(verifyErr?.message || "Invalid or expired password reset link.")
              );
              setStage("invalid");
            }
            return;
          }
          if (active) {
            setStage("ready");
          }
          return;
        }

        // 3. Legacy/implicit hash fragment (#access_token=...&refresh_token=...&type=recovery)
        if (accessToken && refreshToken) {
          const { data, error: setErr } = await withAuthTimeout(
            supabase.auth.setSession({
              access_token: accessToken,
              refresh_token: refreshToken,
            }),
            "Verification timed out while opening your reset session."
          );
          if (setErr || !data?.session) {
            if (active) {
              setRecoveryError(
                mapRecoveryError(setErr?.message || "Invalid or expired password reset link.")
              );
              setStage("invalid");
            }
            return;
          }
          if (active) {
            setStage("ready");
          }
          return;
        }

        // 4. Already exchanged server-side via /auth/callback?next=/auth/reset-password
        const {
          data: { user },
          error: userErr,
        } = await withAuthTimeout(
          supabase.auth.getUser(),
          "Timed out checking your password recovery session."
        );

        if (active) {
          if (user && !userErr) {
            setStage("ready");
          } else {
            setRecoveryError(
              "Your password reset link is missing, invalid, or has expired. Please request a new reset link."
            );
            setStage("invalid");
          }
        }
      } catch (err: unknown) {
        if (active) {
          const message = err instanceof Error ? err.message : "";
          const timedOut = message.toLowerCase().includes("timed out");
          setRecoveryError(
            timedOut
              ? "Connection timed out while verifying your reset link. Check your internet connection and retry, or request a new link."
              : "Unable to verify your password reset link. Please request a new one."
          );
          setCanRetryVerify(timedOut);
          setStage("invalid");
        }
      }
    }

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, session) => {
      if (active && event === "PASSWORD_RECOVERY" && session) {
        setStage("ready");
      }
    });

    establishRecoverySession();

    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, [supabase, verifyAttempt]);

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (stage !== "ready" || loading) return;

    setLoading(true);
    setError(null);

    const formData = new FormData(e.currentTarget);
    const password = String(formData.get("password") || "");
    const confirmPassword = String(formData.get("confirmPassword") || "");

    if (password.length < 8) {
      setError("Password must be at least 8 characters long.");
      setLoading(false);
      return;
    }

    if (password !== confirmPassword) {
      setError("Passwords do not match.");
      setLoading(false);
      return;
    }

    try {
      const { data: updateData, error: updateErr } = await withAuthTimeout(
        supabase.auth.updateUser({
          password,
        }),
        "Saving your new password timed out. Please try again."
      );

      if (updateErr || (updateData && "user" in updateData && !updateData.user)) {
        const msg = updateErr?.message || "Unable to update your password right now.";
        const lower = msg.toLowerCase();
        if (lower.includes("same password") || lower.includes("different from the old")) {
          setError("New password must be different from your previous password.");
        } else if (lower.includes("session") || lower.includes("expired") || lower.includes("jwt")) {
          setRecoveryError("Your reset session has expired. Please request a new password reset link.");
          setStage("invalid");
        } else {
          setError(msg);
        }
        return;
      }

      // Clear recovery session so middleware does not bounce the user past /auth/login
      await withAuthTimeout(supabase.auth.signOut(), "Sign out timed out.", 4000).catch(() => {});
      setStage("updated");

      setTimeout(() => {
        router.push("/auth/login?reset=success");
        router.refresh();
      }, 900);
    } catch (err: unknown) {
      setError(
        err instanceof Error
          ? err.message
          : "Unable to update your password right now. Please try again."
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthContainer type="student">
      <div className="w-full max-w-md mx-auto py-4 sm:py-8">
        <Link
          href="/auth/login"
          className="inline-flex items-center text-sm font-bold text-slate-500 hover:text-slate-800 mb-6 sm:mb-8 transition-colors min-h-[40px]"
        >
          <ArrowLeft className="w-4 h-4 mr-2" />
          Back to Login
        </Link>

        {stage === "verifying" && (
          <div className="py-12 text-center space-y-4">
            <div className="w-10 h-10 border-4 border-[#2563EB] border-t-transparent rounded-full animate-spin mx-auto" />
            <h2 className="text-xl font-bold text-slate-900">Verifying reset link…</h2>
            <p className="text-sm text-slate-500">
              Please wait a moment while we validate your password recovery session.
            </p>
          </div>
        )}

        {stage === "invalid" && (
          <div className="bg-white border border-red-200 rounded-3xl p-6 shadow-xs space-y-4">
            <div className="w-12 h-12 rounded-2xl bg-red-50 text-red-600 flex items-center justify-center">
              <AlertTriangle className="w-6 h-6" />
            </div>
            <h2 className="text-2xl font-black text-slate-900">Reset Link Invalid or Expired</h2>
            <p className="text-sm text-slate-600 leading-relaxed">
              {recoveryError ||
                "This password reset link is invalid or has expired. Please request a fresh link."}
            </p>
            <div className="flex flex-col sm:flex-row gap-3 pt-2">
              {canRetryVerify && (
                <button
                  type="button"
                  onClick={() => setVerifyAttempt((n) => n + 1)}
                  className="flex-1 min-h-[48px] px-5 bg-slate-900 hover:bg-slate-800 text-white font-bold text-sm rounded-2xl flex items-center justify-center transition-colors"
                >
                  Retry Verification
                </button>
              )}
              <Link
                href="/auth/forgot-password"
                className="flex-1 min-h-[48px] px-5 bg-[#2563EB] hover:bg-[#1d4ed8] text-white font-bold text-sm rounded-2xl flex items-center justify-center transition-colors"
              >
                Request New Reset Link
              </Link>
              <Link
                href="/auth/login"
                className="min-h-[48px] px-5 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-sm rounded-2xl flex items-center justify-center transition-colors"
              >
                Back to Login
              </Link>
            </div>
          </div>
        )}

        {stage === "updated" && (
          <div className="bg-emerald-50 border border-emerald-200 rounded-3xl p-6 text-center space-y-4">
            <CheckCircle2 className="w-12 h-12 text-emerald-600 mx-auto" />
            <h2 className="text-2xl font-black text-slate-900">Password Updated!</h2>
            <p className="text-sm text-emerald-800 font-medium">
              Your new password is saved. Redirecting you to the login page…
            </p>
            <Link
              href="/auth/login?reset=success"
              className="inline-flex min-h-[44px] px-5 items-center justify-center rounded-2xl bg-emerald-700 hover:bg-emerald-800 text-white text-sm font-bold transition-colors"
            >
              Continue to Login
            </Link>
          </div>
        )}

        {stage === "ready" && (
          <>
            <h2 className="text-2xl sm:text-3xl font-black text-slate-900 mb-2">
              Create New Password
            </h2>
            <p className="text-sm sm:text-base text-slate-500 mb-7 font-medium">
              Enter your new password below. Use at least 8 characters.
            </p>

            <AnimatePresence mode="wait">
              {error && (
                <motion.div
                  initial={{ opacity: 0, y: -10 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -10 }}
                  className="mb-6 p-4 bg-red-50 text-red-700 rounded-xl text-sm font-medium border border-red-200"
                >
                  {error}
                </motion.div>
              )}
            </AnimatePresence>

            <form onSubmit={handleSubmit} className="space-y-5">
              <div>
                <label htmlFor="reset-password" className="block text-sm font-bold text-slate-900 mb-2">
                  New Password
                </label>
                <div className="relative">
                  <div className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-400">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
                      <path d="M7 11V7a5 5 0 0 1 10 0v4" />
                    </svg>
                  </div>
                  <input
                    id="reset-password"
                    required
                    minLength={8}
                    type={showPassword ? "text" : "password"}
                    name="password"
                    autoComplete="new-password"
                    placeholder="Enter new password (min 8 chars)"
                    className="w-full min-h-[48px] pl-12 pr-12 py-3.5 bg-white border border-slate-200 rounded-[18px] text-sm focus:outline-none focus:ring-2 focus:ring-[#2563EB] focus:border-transparent transition-shadow"
                  />
                  <button
                    type="button"
                    aria-label={showPassword ? "Hide new password" : "Show new password"}
                    onClick={() => setShowPassword(!showPassword)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 min-w-[36px] min-h-[36px] flex items-center justify-center text-slate-400 hover:text-slate-600"
                  >
                    {showPassword ? <EyeOff className="w-5 h-5" /> : <Eye className="w-5 h-5" />}
                  </button>
                </div>
              </div>

              <div>
                <label htmlFor="reset-confirmPassword" className="block text-sm font-bold text-slate-900 mb-2">
                  Confirm New Password
                </label>
                <div className="relative">
                  <div className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-400">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
                      <path d="M7 11V7a5 5 0 0 1 10 0v4" />
                    </svg>
                  </div>
                  <input
                    id="reset-confirmPassword"
                    required
                    minLength={8}
                    type={showConfirmPassword ? "text" : "password"}
                    name="confirmPassword"
                    autoComplete="new-password"
                    placeholder="Confirm new password"
                    className="w-full min-h-[48px] pl-12 pr-12 py-3.5 bg-white border border-slate-200 rounded-[18px] text-sm focus:outline-none focus:ring-2 focus:ring-[#2563EB] focus:border-transparent transition-shadow"
                  />
                  <button
                    type="button"
                    aria-label={showConfirmPassword ? "Hide confirm password" : "Show confirm password"}
                    onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 min-w-[36px] min-h-[36px] flex items-center justify-center text-slate-400 hover:text-slate-600"
                  >
                    {showConfirmPassword ? <EyeOff className="w-5 h-5" /> : <Eye className="w-5 h-5" />}
                  </button>
                </div>
              </div>

              <button
                disabled={loading}
                type="submit"
                className={`w-full min-h-[52px] py-4 text-white font-bold rounded-2xl shadow-lg transition-all bg-[#2563EB] hover:bg-[#1d4ed8] ${
                  loading ? "opacity-70 cursor-not-allowed" : "hover:scale-[1.01]"
                } flex items-center justify-center`}
              >
                {loading ? <Spinner /> : "Reset Password"}
              </button>
            </form>
          </>
        )}
      </div>
    </AuthContainer>
  );
}

function mapRecoveryError(raw: string): string {
  const lower = raw.toLowerCase();
  if (lower.includes("code verifier") || lower.includes("pkce")) {
    return "This reset link could not be verified in this browser. Please open the link in the same browser where you requested it, or request a new reset link.";
  }
  if (
    lower.includes("expired") ||
    lower.includes("otp_expired") ||
    lower.includes("invalid") ||
    lower.includes("access_denied")
  ) {
    return "This password reset link has expired or has already been used. Please request a new reset link.";
  }
  return "Unable to verify this password reset link. Please request a new reset link.";
}

function Spinner() {
  return (
    <svg className="animate-spin h-5 w-5 text-white" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
    </svg>
  );
}
