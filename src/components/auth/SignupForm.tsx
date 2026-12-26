"use client";

import React, { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AuthContainer } from "./AuthContainer";
import { motion, AnimatePresence } from "framer-motion";
import { Mail, Eye, EyeOff, Store, GraduationCap, User, MapPin, Phone } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { registerAction, registerBusinessAction } from "@/features/auth/actions";
import { getAuthCallbackUrl } from "@/lib/config/app-url";

type AuthType = "student" | "business";
type Method = "email" | "google";

export function SignupForm() {
  const [authType, setAuthType] = useState<AuthType>("student");
  const [method, setMethod] = useState<Method>("email");
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const supabase = createClient();
  const router = useRouter();

  const isStudent = authType === "student";
  const primaryColor = isStudent ? "bg-[#2563EB]" : "bg-[#7C3AED]";
  const textColor = isStudent ? "text-[#2563EB]" : "text-[#7C3AED]";
  const hoverColor = isStudent ? "hover:bg-[#1d4ed8]" : "hover:bg-[#6d28d9]";
  const focusRing = isStudent ? "focus:ring-[#2563EB]" : "focus:ring-[#7C3AED]";

  const handleSignup = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setLoading(true);
    setError(null);

    const formData = new FormData(e.currentTarget);
    const data = Object.fromEntries(formData.entries()) as Record<string, string>;
    const termsAccepted = data.terms === "on";

    if ((data.password || "").length < 8) {
      setError("Password must be at least 8 characters long.");
      setLoading(false);
      return;
    }

    if (data.password !== data.confirmPassword) {
      setError("Passwords do not match.");
      setLoading(false);
      return;
    }

    try {
      let requireEmailVerification = false;
      const emailValue = (data.email || "").trim();

      if (isStudent) {
        const res = await registerAction({
          email: emailValue,
          password: data.password,
          confirmPassword: data.confirmPassword,
          fullName: (data.fullName || "").trim(),
          role: "student",
          termsAccepted,
        });

        if (res.error) {
          setError(mapSignupError(res.error));
          setLoading(false);
          return;
        }
        requireEmailVerification = !!res.requireEmailVerification;
      } else {
        const res = await registerBusinessAction({
          email: emailValue,
          password: data.password,
          confirmPassword: data.confirmPassword,
          businessName: (data.businessName || "").trim(),
          ownerName: (data.ownerName || "").trim(),
          phone: (data.phone || "").trim(),
          city: (data.city || "").trim(),
          role: "owner",
          termsAccepted,
        });

        if (res.error) {
          setError(mapSignupError(res.error));
          setLoading(false);
          return;
        }
        requireEmailVerification = !!res.requireEmailVerification;
      }

      if (requireEmailVerification) {
        router.push(`/auth/check-email?email=${encodeURIComponent(emailValue)}`);
      } else {
        router.push(isStudent ? "/customer/shops" : "/shop/orders");
        router.refresh();
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "An unexpected error occurred during signup.";
      setError(mapSignupError(msg));
      setLoading(false);
    }
  };

  const handleGoogleSignup = async () => {
    const role = authType === "business" ? "owner" : "student";
    document.cookie = `auth_role=${role}; path=/; max-age=3600; SameSite=Lax`;

    await supabase.auth.signInWithOAuth({
      provider: "google",
      options: {
        redirectTo: getAuthCallbackUrl(window.location.origin),
        queryParams: {
          access_type: "offline",
          prompt: "consent",
        },
      },
    });
  };

  return (
    <AuthContainer type={authType}>
      <div className="w-full max-w-md mx-auto py-4 sm:py-8">
        {/* Role Switcher */}
        <div className="bg-slate-100 p-1.5 rounded-2xl flex items-center mb-8 sm:mb-10 relative">
          <motion.div
            className="absolute top-1.5 bottom-1.5 w-[calc(50%-6px)] bg-white rounded-xl shadow-sm border border-slate-200/50"
            animate={{ left: isStudent ? "6px" : "calc(50%)" }}
            transition={{ type: "spring", stiffness: 300, damping: 30 }}
          />
          <button
            type="button"
            onClick={() => {
              setAuthType("student");
              setMethod("email");
              setError(null);
            }}
            className={`flex-1 flex items-center justify-center gap-2 py-3 rounded-xl text-sm font-bold z-10 transition-colors ${
              isStudent ? "text-slate-900" : "text-slate-500 hover:text-slate-700"
            }`}
          >
            <GraduationCap className={`w-4 h-4 ${isStudent ? textColor : ""}`} />
            Student
          </button>
          <button
            type="button"
            onClick={() => {
              setAuthType("business");
              setMethod("email");
              setError(null);
            }}
            className={`flex-1 flex items-center justify-center gap-2 py-3 rounded-xl text-sm font-bold z-10 transition-colors ${
              !isStudent ? "text-slate-900" : "text-slate-500 hover:text-slate-700"
            }`}
          >
            <Store className={`w-4 h-4 ${!isStudent ? textColor : ""}`} />
            Business
          </button>
        </div>

        <h2 className="text-2xl sm:text-3xl font-black text-slate-900 mb-2">
          Create {isStudent ? "your" : "your Business"} account
        </h2>
        <p className="text-sm sm:text-base text-slate-500 mb-7 font-medium">
          Sign up with email or Google and start {isStudent ? "printing" : "managing your print shop"} smarter
        </p>

        {/* Method Switcher */}
        <div className="flex border-b border-slate-200 mb-7">
          <MethodTab
            label="Email"
            icon={<Mail className="w-4 h-4" />}
            active={method === "email"}
            onClick={() => {
              setMethod("email");
              setError(null);
            }}
            activeColor={textColor}
          />
          <MethodTab
            label="Google"
            icon={
              <svg width="16" height="16" viewBox="0 0 24 24">
                <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
                <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
                <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" />
                <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" />
              </svg>
            }
            active={method === "google"}
            onClick={() => {
              setMethod("google");
              setError(null);
            }}
            activeColor={textColor}
          />
        </div>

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

        {method === "email" && (
          <motion.form
            key={`form-${authType}-email`}
            initial={{ opacity: 0, x: 20 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: -20 }}
            onSubmit={handleSignup}
            className="space-y-4 sm:space-y-5 pb-10"
          >
            {isStudent ? (
              <div>
                <label htmlFor="signup-fullName" className="block text-sm font-bold text-slate-900 mb-2">
                  Full Name
                </label>
                <div className="relative">
                  <User className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-400" />
                  <input
                    id="signup-fullName"
                    required
                    type="text"
                    name="fullName"
                    autoComplete="name"
                    placeholder="Enter your full name"
                    className={`w-full min-h-[48px] pl-12 pr-4 py-3.5 bg-white border border-slate-200 rounded-[18px] text-sm focus:outline-none focus:ring-2 ${focusRing} focus:border-transparent transition-shadow`}
                  />
                </div>
              </div>
            ) : (
              <>
                <div>
                  <label htmlFor="signup-businessName" className="block text-sm font-bold text-slate-900 mb-2">
                    Business / Shop Name
                  </label>
                  <div className="relative">
                    <Store className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-400" />
                    <input
                      id="signup-businessName"
                      required
                      type="text"
                      name="businessName"
                      placeholder="Enter your shop or business name"
                      className={`w-full min-h-[48px] pl-12 pr-4 py-3.5 bg-white border border-slate-200 rounded-[18px] text-sm focus:outline-none focus:ring-2 ${focusRing} focus:border-transparent transition-shadow`}
                    />
                  </div>
                </div>
                <div>
                  <label htmlFor="signup-ownerName" className="block text-sm font-bold text-slate-900 mb-2">
                    Owner Name
                  </label>
                  <div className="relative">
                    <User className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-400" />
                    <input
                      id="signup-ownerName"
                      required
                      type="text"
                      name="ownerName"
                      autoComplete="name"
                      placeholder="Enter owner name"
                      className={`w-full min-h-[48px] pl-12 pr-4 py-3.5 bg-white border border-slate-200 rounded-[18px] text-sm focus:outline-none focus:ring-2 ${focusRing} focus:border-transparent transition-shadow`}
                    />
                  </div>
                </div>
              </>
            )}

            <div>
              <label htmlFor="signup-email" className="block text-sm font-bold text-slate-900 mb-2">
                {isStudent ? "Email Address" : "Business Email"}
              </label>
              <div className="relative">
                <Mail className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-400" />
                <input
                  id="signup-email"
                  required
                  type="email"
                  name="email"
                  autoComplete="email"
                  placeholder={isStudent ? "Enter your email" : "Enter your business email"}
                  className={`w-full min-h-[48px] pl-12 pr-4 py-3.5 bg-white border border-slate-200 rounded-[18px] text-sm focus:outline-none focus:ring-2 ${focusRing} focus:border-transparent transition-shadow`}
                />
              </div>
            </div>

            {!isStudent && (
              <>
                <div>
                  <label htmlFor="signup-phone" className="block text-sm font-bold text-slate-900 mb-2">
                    Contact Number (Optional)
                  </label>
                  <div className="relative">
                    <Phone className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-400" />
                    <input
                      id="signup-phone"
                      type="tel"
                      name="phone"
                      autoComplete="tel"
                      placeholder="Optional shop contact number"
                      className={`w-full min-h-[48px] pl-12 pr-4 py-3.5 bg-white border border-slate-200 rounded-[18px] text-sm focus:outline-none focus:ring-2 ${focusRing} focus:border-transparent transition-shadow`}
                    />
                  </div>
                </div>
                <div>
                  <label htmlFor="signup-city" className="block text-sm font-bold text-slate-900 mb-2">
                    Shop Location (City)
                  </label>
                  <div className="relative">
                    <MapPin className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-400" />
                    <input
                      id="signup-city"
                      required
                      type="text"
                      name="city"
                      placeholder="Enter your city"
                      className={`w-full min-h-[48px] pl-12 pr-4 py-3.5 bg-white border border-slate-200 rounded-[18px] text-sm focus:outline-none focus:ring-2 ${focusRing} focus:border-transparent transition-shadow`}
                    />
                  </div>
                </div>
              </>
            )}

            <div>
              <label htmlFor="signup-password" className="block text-sm font-bold text-slate-900 mb-2">
                Password
              </label>
              <div className="relative">
                <div className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-400">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
                    <path d="M7 11V7a5 5 0 0 1 10 0v4" />
                  </svg>
                </div>
                <input
                  id="signup-password"
                  required
                  minLength={8}
                  type={showPassword ? "text" : "password"}
                  name="password"
                  autoComplete="new-password"
                  placeholder={isStudent ? "Create a password (min 8 chars)" : "Create a strong password"}
                  className={`w-full min-h-[48px] pl-12 pr-12 py-3.5 bg-white border border-slate-200 rounded-[18px] text-sm focus:outline-none focus:ring-2 ${focusRing} focus:border-transparent transition-shadow`}
                />
                <button
                  type="button"
                  aria-label={showPassword ? "Hide password" : "Show password"}
                  onClick={() => setShowPassword(!showPassword)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 min-w-[36px] min-h-[36px] flex items-center justify-center text-slate-400 hover:text-slate-600"
                >
                  {showPassword ? <EyeOff className="w-5 h-5" /> : <Eye className="w-5 h-5" />}
                </button>
              </div>
            </div>

            <div>
              <label htmlFor="signup-confirmPassword" className="block text-sm font-bold text-slate-900 mb-2">
                Confirm Password
              </label>
              <div className="relative">
                <div className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-400">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
                    <path d="M7 11V7a5 5 0 0 1 10 0v4" />
                  </svg>
                </div>
                <input
                  id="signup-confirmPassword"
                  required
                  minLength={8}
                  type={showConfirmPassword ? "text" : "password"}
                  name="confirmPassword"
                  autoComplete="new-password"
                  placeholder="Confirm your password"
                  className={`w-full min-h-[48px] pl-12 pr-12 py-3.5 bg-white border border-slate-200 rounded-[18px] text-sm focus:outline-none focus:ring-2 ${focusRing} focus:border-transparent transition-shadow`}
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

            <div className="flex items-start gap-3 pt-1">
              <input
                required
                type="checkbox"
                name="terms"
                id="terms"
                className="mt-0.5 w-5 h-5 rounded-md border-slate-300 text-blue-600 focus:ring-blue-500 shrink-0"
              />
              <label htmlFor="terms" className="text-sm font-medium text-slate-600 leading-snug">
                I agree to the{" "}
                <Link href="/terms" className={textColor}>
                  Terms &amp; Conditions
                </Link>
                ,{" "}
                <Link href="/privacy" className={textColor}>
                  Privacy Policy
                </Link>
                , and{" "}
                <Link href="/policies" className={textColor}>
                  Platform Policies
                </Link>
              </label>
            </div>

            <button
              disabled={loading}
              type="submit"
              className={`w-full min-h-[52px] mt-2 py-4 text-white font-bold rounded-2xl shadow-lg transition-all ${primaryColor} ${hoverColor} ${
                loading ? "opacity-70 cursor-not-allowed" : "hover:scale-[1.01]"
              } flex items-center justify-center`}
            >
              {loading ? <Spinner /> : "Sign Up"}
            </button>
          </motion.form>
        )}

        {method === "google" && (
          <motion.div
            key="google-form"
            initial={{ opacity: 0, x: 20 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: -20 }}
            className="space-y-6 text-center"
          >
            <div className="py-6 text-slate-500 font-medium">
              Sign up quickly using your Google account.
            </div>
            <button
              type="button"
              onClick={handleGoogleSignup}
              className="w-full min-h-[52px] py-4 bg-white text-slate-800 font-bold rounded-2xl border border-slate-200 hover:bg-slate-50 shadow-sm transition-all flex items-center justify-center gap-3 hover:scale-[1.01]"
            >
              <svg width="24" height="24" viewBox="0 0 24 24">
                <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
                <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
                <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" />
                <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" />
              </svg>
              Continue with Google
            </button>
          </motion.div>
        )}

        {method !== "google" && (
          <>
            <div className="flex items-center gap-4 mb-6">
              <div className="h-px bg-slate-200 flex-1" />
              <span className="text-sm font-medium text-slate-400">or</span>
              <div className="h-px bg-slate-200 flex-1" />
            </div>

            <button
              onClick={handleGoogleSignup}
              type="button"
              className="w-full min-h-[50px] py-3.5 bg-white text-slate-800 font-bold rounded-2xl border border-slate-200 hover:bg-slate-50 shadow-sm transition-all flex items-center justify-center gap-3"
            >
              <svg width="20" height="20" viewBox="0 0 24 24">
                <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
                <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
                <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" />
                <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" />
              </svg>
              Continue with Google
            </button>
          </>
        )}

        <div className="mt-10 text-center text-sm font-medium text-slate-500 pb-8">
          Already have {isStudent ? "an" : "a Business"} account?{" "}
          <Link href={`/auth/login?type=${authType}`} className={`font-bold ${textColor} hover:underline`}>
            Login
          </Link>
        </div>
      </div>
    </AuthContainer>
  );
}

function mapSignupError(raw: string): string {
  const lower = raw.toLowerCase();
  if (lower.includes("already registered") || lower.includes("already exists")) {
    return "An account with this email address already exists. Please log in instead.";
  }
  if (lower.includes("rate limit") || lower.includes("too many")) {
    return "Too many signup attempts. Please wait a minute and try again.";
  }
  return raw;
}

function MethodTab({
  label,
  icon,
  active,
  onClick,
  activeColor,
}: {
  label: string;
  icon: React.ReactNode;
  active: boolean;
  onClick: () => void;
  activeColor: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex-1 flex items-center justify-center gap-2 pb-4 pt-2 font-bold text-sm relative transition-colors ${
        active ? activeColor : "text-slate-400 hover:text-slate-600"
      }`}
    >
      {icon} {label}
      {active && (
        <motion.div
          layoutId="signupMethodTab"
          className={`absolute bottom-0 left-0 right-0 h-0.5 rounded-t-full ${activeColor.replace("text-", "bg-")}`}
        />
      )}
    </button>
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
