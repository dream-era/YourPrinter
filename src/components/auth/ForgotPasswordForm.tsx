"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { AuthContainer } from "./AuthContainer";
import { motion, AnimatePresence } from "framer-motion";
import { Mail, ArrowLeft, CheckCircle2 } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { getPasswordResetRedirectUrl } from "@/lib/config/app-url";

export function ForgotPasswordForm() {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sentEmail, setSentEmail] = useState<string | null>(null);
  const [cooldown, setCooldown] = useState(0);
  const supabase = createClient();

  useEffect(() => {
    if (cooldown <= 0) return;
    const t = setTimeout(() => setCooldown((c) => Math.max(0, c - 1)), 1000);
    return () => clearTimeout(t);
  }, [cooldown]);

  const sendResetEmail = async (email: string) => {
    setLoading(true);
    setError(null);

    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    try {
      const redirectTo = getPasswordResetRedirectUrl(window.location.origin);
      const result = await Promise.race([
        supabase.auth.resetPasswordForEmail(email, { redirectTo }),
        new Promise<never>((_, reject) => {
          timeoutId = setTimeout(() => {
            reject(new Error("Request timed out while sending the reset email. Please try again."));
          }, 12000);
        }),
      ]);

      const resetError = result?.error;
      if (resetError) {
        const lower = resetError.message.toLowerCase();
        if (lower.includes("rate limit") || lower.includes("too many") || lower.includes("seconds")) {
          setError("Please wait a minute before requesting another password reset link.");
        } else {
          // Never expose whether an email address is registered
          setSentEmail(email);
          setCooldown(60);
        }
      } else {
        setSentEmail(email);
        setCooldown(60);
      }
    } catch (err: unknown) {
      setError(
        err instanceof Error
          ? err.message
          : "Unable to send the password reset email right now. Please try again."
      );
    } finally {
      if (timeoutId !== undefined) clearTimeout(timeoutId);
      setLoading(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (loading) return;
    const formData = new FormData(e.currentTarget);
    const email = String(formData.get("email") || "").trim();
    if (!email) {
      setError("Please enter your registered email address.");
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setError("Please enter a valid email address.");
      return;
    }
    await sendResetEmail(email);
  };

  return (
    <AuthContainer type="student">
      <div className="w-full max-w-md mx-auto py-4 sm:py-0">
        <Link
          href="/auth/login"
          className="inline-flex items-center text-sm font-bold text-slate-500 hover:text-slate-800 mb-6 sm:mb-8 transition-colors min-h-[40px]"
        >
          <ArrowLeft className="w-4 h-4 mr-2" />
          Back to Login
        </Link>

        <h2 className="text-2xl sm:text-3xl font-black text-slate-900 mb-2">Forgot Password</h2>
        <p className="text-sm sm:text-base text-slate-500 mb-7 font-medium">
          Enter your registered email address and we&apos;ll send you a secure link to create a new password.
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
          {sentEmail && (
            <motion.div
              initial={{ opacity: 0, y: -10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -10 }}
              className="mb-6 p-4 bg-emerald-50 text-emerald-800 rounded-xl text-sm font-medium border border-emerald-200 space-y-2.5"
            >
              <div className="flex items-start gap-2.5">
                <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
                <div>
                  <p className="font-bold text-emerald-900">Password reset link sent!</p>
                  <p className="mt-1 leading-relaxed">
                    If an account exists for <span className="font-bold break-all">{sentEmail}</span>, we sent a
                    recovery link. Open that email on your phone or computer and tap the reset link to set a new
                    password.
                  </p>
                  <p className="mt-1.5 text-xs text-emerald-700">
                    Tip: Check your spam or promotions folder if you don&apos;t see it within a minute.
                  </p>
                </div>
              </div>
              {cooldown > 0 ? (
                <p className="text-xs font-semibold text-emerald-700 pl-7">
                  You can resend the link in {cooldown}s
                </p>
              ) : (
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => sendResetEmail(sentEmail)}
                  className="ml-7 text-xs font-bold text-emerald-800 underline hover:text-emerald-950"
                >
                  Send reset link again
                </button>
              )}
            </motion.div>
          )}
        </AnimatePresence>

        <form onSubmit={handleSubmit} className="space-y-5">
          <div>
            <label htmlFor="forgot-email" className="block text-sm font-bold text-slate-900 mb-2">
              Email Address
            </label>
            <div className="relative">
              <Mail className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-400" />
              <input
                id="forgot-email"
                required
                type="email"
                name="email"
                autoComplete="email"
                defaultValue={sentEmail || ""}
                placeholder="Enter your registered email"
                className="w-full min-h-[48px] pl-12 pr-4 py-3.5 bg-white border border-slate-200 rounded-[18px] text-sm focus:outline-none focus:ring-2 focus:ring-[#2563EB] focus:border-transparent transition-shadow"
              />
            </div>
          </div>

          <button
            disabled={loading}
            type="submit"
            className={`w-full min-h-[52px] py-4 text-white font-bold rounded-2xl shadow-lg transition-all bg-[#2563EB] hover:bg-[#1d4ed8] ${
              loading ? "opacity-70 cursor-not-allowed" : "hover:scale-[1.01]"
            } flex items-center justify-center`}
          >
            {loading ? <Spinner /> : sentEmail ? "Resend Reset Link" : "Send Reset Link"}
          </button>
        </form>
      </div>
    </AuthContainer>
  );
}

function Spinner() {
  return (
    <svg className="animate-spin h-5 w-5 text-white" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
    </svg>
  );
}
