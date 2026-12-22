"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AuthContainer } from "./AuthContainer";
import { motion, AnimatePresence } from "framer-motion";
import { Mail, Phone, Eye, EyeOff, Store, GraduationCap, User, MapPin, ShieldCheck, ArrowLeft } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { registerAction, registerBusinessAction } from "@/features/auth/actions";
import {
  COUNTRY_DIAL_CODES,
  DEFAULT_COUNTRY_CODE,
  mapPhoneAuthError,
  normalizePhoneToE164,
} from "@/lib/auth/phone";

type AuthType = "student" | "business";
type Method = "email" | "mobile" | "google";

export function SignupForm() {
  const [authType, setAuthType] = useState<AuthType>("student");
  const [method, setMethod] = useState<Method>("email");
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [providerDisabled, setProviderDisabled] = useState(false);

  // Mobile OTP state
  const [countryCode, setCountryCode] = useState(DEFAULT_COUNTRY_CODE);
  const [mobilePhoneInput, setMobilePhoneInput] = useState("");
  const [mobileFullName, setMobileFullName] = useState("");
  const [otpSent, setOtpSent] = useState(false);
  const [verifiedE164Phone, setVerifiedE164Phone] = useState("");
  const [otpCode, setOtpCode] = useState("");
  const [countdown, setCountdown] = useState(0);

  const supabase = createClient();
  const router = useRouter();

  useEffect(() => {
    if (countdown <= 0) return;
    const timer = setTimeout(() => setCountdown((prev) => Math.max(0, prev - 1)), 1000);
    return () => clearTimeout(timer);
  }, [countdown]);

  const isStudent = authType === "student";
  const primaryColor = isStudent ? "bg-[#2563EB]" : "bg-[#7C3AED]";
  const textColor = isStudent ? "text-[#2563EB]" : "text-[#7C3AED]";
  const hoverColor = isStudent ? "hover:bg-[#1d4ed8]" : "hover:bg-[#6d28d9]";
  const focusRing = isStudent ? "focus:ring-[#2563EB]" : "focus:ring-[#7C3AED]";

  const handleSignup = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    setProviderDisabled(false);

    if (method === "mobile") {
      if (!otpSent) {
        const trimmedName = mobileFullName.trim();
        if (trimmedName.length < 2) {
          setError("Please enter your full name (at least 2 characters).");
          setLoading(false);
          return;
        }
        const normalized = normalizePhoneToE164(mobilePhoneInput, countryCode);
        if (!normalized.ok) {
          setError(normalized.error);
          setLoading(false);
          return;
        }

        const targetRole = isStudent ? "student" : "owner";
        const { error: otpError } = await supabase.auth.signInWithOtp({
          phone: normalized.e164,
          options: {
            shouldCreateUser: true,
            data: {
              full_name: trimmedName,
              phone: normalized.e164,
              role: targetRole,
            },
          },
        });

        if (otpError) {
          const friendly = mapPhoneAuthError(otpError.message);
          setProviderDisabled(friendly.providerDisabled);
          setError(friendly.message);
          setLoading(false);
          return;
        }

        setVerifiedE164Phone(normalized.e164);
        setOtpSent(true);
        setOtpCode("");
        setCountdown(60);
        setLoading(false);
        return;
      }

      // Step 2: Verify 6-digit SMS OTP
      const cleanToken = otpCode.replace(/\D/g, "");
      if (cleanToken.length !== 6) {
        setError("Please enter the 6-digit verification code sent to your mobile.");
        setLoading(false);
        return;
      }

      const { data: verifyData, error: verifyError } = await supabase.auth.verifyOtp({
        phone: verifiedE164Phone,
        token: cleanToken,
        type: "sms",
      });

      if (verifyError || !verifyData?.user) {
        const friendly = mapPhoneAuthError(verifyError?.message);
        setError(friendly.message);
        setLoading(false);
        return;
      }

      const targetRole = isStudent ? "student" : "owner";
      const profileRes = await fetch("/api/auth/phone-profile", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fullName: mobileFullName.trim(),
          phone: verifiedE164Phone,
          role: targetRole,
        }),
      });

      const profileJson = await profileRes.json().catch(() => ({}));
      if (!profileRes.ok) {
        setError(profileJson.error || "Verified phone, but profile setup failed. Please try logging in.");
        setLoading(false);
        return;
      }

      const resolvedRole = profileJson.profile?.role || targetRole;
      router.push(resolvedRole === "owner" || resolvedRole === "staff" ? "/shop/orders" : "/customer/shops");
      router.refresh();
      return;
    }

    const formData = new FormData(e.currentTarget);
    const data = Object.fromEntries(formData.entries()) as any;
    data.termsAccepted = data.terms === "on";

    if (data.password !== data.confirmPassword) {
      setError("Passwords do not match");
      setLoading(false);
      return;
    }

    let normalizedContactPhone = data.phone || "";
    if (normalizedContactPhone) {
      const normalized = normalizePhoneToE164(normalizedContactPhone, countryCode);
      if (!normalized.ok) {
        setError(normalized.error);
        setLoading(false);
        return;
      }
      normalizedContactPhone = normalized.e164;
    }

    try {
      let requireEmailVerification = false;

      if (isStudent) {
        const res = await registerAction({
          email: data.email,
          password: data.password,
          confirmPassword: data.confirmPassword,
          fullName: data.fullName,
          phone: normalizedContactPhone,
          role: "student",
          termsAccepted: data.termsAccepted,
        });

        if (res.error) {
          setError(res.error);
          setLoading(false);
          return;
        }
        requireEmailVerification = !!res.requireEmailVerification;
      } else {
        const res = await registerBusinessAction({
          email: data.email,
          password: data.password,
          confirmPassword: data.confirmPassword,
          businessName: data.businessName,
          ownerName: data.ownerName,
          phone: normalizedContactPhone,
          city: data.city || "",
          role: "owner",
          termsAccepted: data.termsAccepted,
        });

        if (res.error) {
          setError(res.error);
          setLoading(false);
          return;
        }
        requireEmailVerification = !!res.requireEmailVerification;
      }

      if (requireEmailVerification) {
        const emailVal = (document.querySelector('input[name="email"]') as HTMLInputElement)?.value || "";
        router.push(`/auth/check-email?email=${encodeURIComponent(emailVal)}`);
      } else {
        router.push(isStudent ? "/customer/shops" : "/shop/orders");
        router.refresh();
      }
    } catch (err: any) {
      console.error("Signup error:", err);
      setError(err.message || "An unexpected error occurred during signup.");
      setLoading(false);
    }
  };

  const handleResendSignupOtp = async () => {
    if (countdown > 0 || !verifiedE164Phone) return;
    setLoading(true);
    setError(null);
    const { error: resendErr } = await supabase.auth.signInWithOtp({
      phone: verifiedE164Phone,
      options: {
        shouldCreateUser: true,
        data: {
          full_name: mobileFullName.trim(),
          phone: verifiedE164Phone,
          role: isStudent ? "student" : "owner",
        },
      },
    });
    if (resendErr) {
      const friendly = mapPhoneAuthError(resendErr.message);
      setProviderDisabled(friendly.providerDisabled);
      setError(friendly.message);
    } else {
      setCountdown(60);
    }
    setLoading(false);
  };

  const handleGoogleSignup = async () => {
    const role = authType === "business" ? "owner" : "student";
    // Set a cookie so the callback route knows which role to assign if the user is new
    document.cookie = `auth_role=${role}; path=/; max-age=3600; SameSite=Lax`;
    
    await supabase.auth.signInWithOAuth({
      provider: "google",
      options: {
        redirectTo: `${window.location.origin}/auth/callback`,
        queryParams: {
          access_type: "offline",
          prompt: "consent",
        },
      },
    });
  };

  return (
    <AuthContainer type={authType}>
      <div className="w-full max-w-md mx-auto py-8">
        
        {/* Role Switcher */}
        <div className="bg-slate-100 p-1.5 rounded-2xl flex items-center mb-10 relative">
          <motion.div
            className="absolute top-1.5 bottom-1.5 w-[calc(50%-6px)] bg-white rounded-xl shadow-sm border border-slate-200/50"
            animate={{ left: isStudent ? "6px" : "calc(50%)" }}
            transition={{ type: "spring", stiffness: 300, damping: 30 }}
          />
          <button
            type="button"
            onClick={() => { setAuthType("student"); setMethod("email"); setOtpSent(false); setError(null); setProviderDisabled(false); }}
            className={`flex-1 flex items-center justify-center gap-2 py-3 rounded-xl text-sm font-bold z-10 transition-colors ${isStudent ? 'text-slate-900' : 'text-slate-500 hover:text-slate-700'}`}
          >
            <GraduationCap className={`w-4 h-4 ${isStudent ? textColor : ''}`} />
            Student
          </button>
          <button
            type="button"
            onClick={() => { setAuthType("business"); setMethod("email"); setOtpSent(false); setError(null); setProviderDisabled(false); }}
            className={`flex-1 flex items-center justify-center gap-2 py-3 rounded-xl text-sm font-bold z-10 transition-colors ${!isStudent ? 'text-slate-900' : 'text-slate-500 hover:text-slate-700'}`}
          >
            <Store className={`w-4 h-4 ${!isStudent ? textColor : ''}`} />
            Business
          </button>
        </div>

        <h2 className="text-3xl font-black text-slate-900 mb-2">Create {isStudent ? "your" : "your Business"} account</h2>
        <p className="text-slate-500 mb-8 font-medium">Sign up and start {isStudent ? "printing" : "managing your print shop"} smarter</p>

        {/* Method Switcher */}
        <div className="flex border-b border-slate-200 mb-8">
          <MethodTab label="Email" icon={<Mail className="w-4 h-4" />} active={method === "email"} onClick={() => { setMethod("email"); setError(null); setProviderDisabled(false); }} activeColor={textColor} />
          <MethodTab label="Mobile" icon={<Phone className="w-4 h-4" />} active={method === "mobile"} onClick={() => { setMethod("mobile"); setError(null); setProviderDisabled(false); }} activeColor={textColor} />
          <MethodTab label="Google" icon={
            <svg width="16" height="16" viewBox="0 0 24 24"><path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"/><path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/><path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"/><path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"/></svg>
          } active={method === "google"} onClick={() => { setMethod("google"); setError(null); setProviderDisabled(false); }} activeColor={textColor} />
        </div>

        <AnimatePresence mode="wait">
          {error && (
            <motion.div initial={{ opacity: 0, y: -10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -10 }} className="mb-6 p-4 bg-red-50 text-red-700 rounded-xl text-sm font-medium border border-red-200 space-y-2.5">
              <p>{error}</p>
              {providerDisabled && (
                <div className="flex flex-wrap gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => { setMethod("email"); setError(null); setProviderDisabled(false); }}
                    className="min-h-[36px] px-3 py-1.5 rounded-lg bg-white border border-red-200 text-xs font-bold text-slate-800 hover:bg-slate-50"
                  >
                    Use Email Signup
                  </button>
                  <button
                    type="button"
                    onClick={handleGoogleSignup}
                    className="min-h-[36px] px-3 py-1.5 rounded-lg bg-[#2563EB] text-white text-xs font-bold hover:bg-blue-700"
                  >
                    Continue with Google
                  </button>
                </div>
              )}
            </motion.div>
          )}
        </AnimatePresence>

        {method === "mobile" && (
          <motion.form key={`form-mobile-${authType}`} initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -20 }} onSubmit={handleSignup} className="space-y-5 pb-12">
            {!otpSent ? (
              <>
                <div>
                  <label htmlFor="mobile-fullName" className="block text-sm font-bold text-slate-900 mb-2">
                    {isStudent ? "Full Name" : "Owner / Contact Name"}
                  </label>
                  <div className="relative">
                    <User className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-400" />
                    <input
                      id="mobile-fullName"
                      required
                      type="text"
                      name="mobileFullName"
                      value={mobileFullName}
                      onChange={(e) => setMobileFullName(e.target.value)}
                      placeholder="Enter your full name"
                      className={`w-full min-h-[48px] pl-12 pr-4 py-3.5 bg-white border border-slate-200 rounded-[18px] text-sm focus:outline-none focus:ring-2 ${focusRing} focus:border-transparent transition-shadow`}
                    />
                  </div>
                </div>

                <div>
                  <label htmlFor="mobile-phone" className="block text-sm font-bold text-slate-900 mb-2">
                    Mobile Number
                  </label>
                  <div className="flex gap-2">
                    <select
                      aria-label="Country code"
                      value={countryCode}
                      onChange={(e) => setCountryCode(e.target.value)}
                      className={`min-h-[48px] px-2.5 bg-slate-50 border border-slate-200 rounded-[18px] text-sm font-bold text-slate-800 focus:outline-none focus:ring-2 ${focusRing} shrink-0`}
                    >
                      {COUNTRY_DIAL_CODES.map((c) => (
                        <option key={c.code} value={c.code}>
                          {c.flag} {c.code}
                        </option>
                      ))}
                    </select>
                    <div className="relative flex-1 min-w-0">
                      <Phone className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-400" />
                      <input
                        id="mobile-phone"
                        required
                        type="tel"
                        inputMode="numeric"
                        autoComplete="tel-national"
                        name="mobilePhone"
                        value={mobilePhoneInput}
                        onChange={(e) => setMobilePhoneInput(e.target.value)}
                        placeholder={countryCode === "+91" ? "10-digit mobile number" : "Mobile number"}
                        className={`w-full min-h-[48px] pl-12 pr-4 py-3.5 bg-white border border-slate-200 rounded-[18px] text-sm focus:outline-none focus:ring-2 ${focusRing} focus:border-transparent transition-shadow`}
                      />
                    </div>
                  </div>
                  <p className="mt-1.5 text-xs text-slate-500">
                    We&apos;ll send a 6-digit SMS OTP to verify your number.
                  </p>
                </div>

                <div className="flex items-center gap-3 pt-1">
                  <input required type="checkbox" name="mobileTerms" id="mobile-terms" className="w-5 h-5 rounded-md border-slate-300 text-blue-600 focus:ring-blue-500" />
                  <label htmlFor="mobile-terms" className="text-sm font-medium text-slate-600">
                    I agree to the <Link href="/about" className={textColor}>Terms of Service</Link> and <Link href="/about" className={textColor}>Privacy Policy</Link>
                  </label>
                </div>

                <button disabled={loading} type="submit" className={`w-full min-h-[52px] mt-2 py-4 text-white font-bold rounded-2xl shadow-lg transition-all ${primaryColor} ${hoverColor} ${loading ? 'opacity-70 cursor-not-allowed' : 'hover:scale-[1.01]'} flex items-center justify-center`}>
                  {loading ? <Spinner /> : "Send Verification OTP"}
                </button>
              </>
            ) : (
              <div className="space-y-5 bg-slate-50/80 border border-slate-200/80 rounded-2xl p-5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-slate-900 font-bold text-sm">
                    <ShieldCheck className={`w-5 h-5 ${textColor}`} />
                    Verify {verifiedE164Phone}
                  </div>
                  <button
                    type="button"
                    onClick={() => { setOtpSent(false); setError(null); setOtpCode(""); }}
                    className="inline-flex items-center gap-1 text-xs font-bold text-slate-600 hover:text-slate-900 min-h-[36px] px-2"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" /> Change
                  </button>
                </div>

                <div>
                  <label htmlFor="signup-otp" className="block text-sm font-bold text-slate-900 mb-2">
                    Enter 6-digit OTP
                  </label>
                  <input
                    id="signup-otp"
                    required
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    value={otpCode}
                    onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                    placeholder="• • • • • •"
                    className={`w-full min-h-[52px] px-4 py-3.5 bg-white border border-slate-200 rounded-[18px] text-center text-xl tracking-[0.4em] font-bold focus:outline-none focus:ring-2 ${focusRing} focus:border-transparent transition-shadow`}
                  />
                  <div className="mt-3 flex items-center justify-between text-xs">
                    <span className="text-slate-500">SMS sent to {verifiedE164Phone}</span>
                    {countdown > 0 ? (
                      <span className="text-slate-500 font-semibold">Resend in {countdown}s</span>
                    ) : (
                      <button
                        type="button"
                        disabled={loading}
                        onClick={handleResendSignupOtp}
                        className={`font-bold ${textColor} hover:underline min-h-[32px]`}
                      >
                        Resend OTP
                      </button>
                    )}
                  </div>
                </div>

                <button disabled={loading} type="submit" className={`w-full min-h-[52px] py-4 text-white font-bold rounded-2xl shadow-lg transition-all ${primaryColor} ${hoverColor} ${loading ? 'opacity-70 cursor-not-allowed' : 'hover:scale-[1.01]'} flex items-center justify-center`}>
                  {loading ? <Spinner /> : "Verify & Create Account"}
                </button>
              </div>
            )}
          </motion.form>
        )}

        {method === "email" && (
          <motion.form key={`form-${authType}-${method}`} initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -20 }} onSubmit={handleSignup} className="space-y-5 pb-12">
            
            {/* Student Specific Fields */}
            {isStudent && (
              <div>
                <label className="block text-sm font-bold text-slate-900 mb-2">Full Name</label>
                <div className="relative">
                  <User className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-400" />
                  <input required type="text" name="fullName" placeholder="Enter your full name" className={`w-full pl-12 pr-4 py-3.5 bg-white border border-slate-200 rounded-[18px] text-sm focus:outline-none focus:ring-2 ${focusRing} focus:border-transparent transition-shadow`} />
                </div>
              </div>
            )}

            {/* Business Specific Fields */}
            {!isStudent && (
              <>
                <div>
                  <label className="block text-sm font-bold text-slate-900 mb-2">Business / Shop Name</label>
                  <div className="relative">
                    <Store className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-400" />
                    <input required type="text" name="businessName" placeholder="Enter your shop or business name" className={`w-full pl-12 pr-4 py-3.5 bg-white border border-slate-200 rounded-[18px] text-sm focus:outline-none focus:ring-2 ${focusRing} focus:border-transparent transition-shadow`} />
                  </div>
                </div>
                <div>
                  <label className="block text-sm font-bold text-slate-900 mb-2">Owner Name</label>
                  <div className="relative">
                    <User className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-400" />
                    <input required type="text" name="ownerName" placeholder="Enter owner name" className={`w-full pl-12 pr-4 py-3.5 bg-white border border-slate-200 rounded-[18px] text-sm focus:outline-none focus:ring-2 ${focusRing} focus:border-transparent transition-shadow`} />
                  </div>
                </div>
              </>
            )}

            {/* Email Field */}
            <div>
              <label className="block text-sm font-bold text-slate-900 mb-2">{isStudent ? "Email Address" : "Business Email"}</label>
              <div className="relative">
                <Mail className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-400" />
                <input required type="email" name="email" placeholder={isStudent ? "Enter your email" : "Enter your business email"} className={`w-full pl-12 pr-4 py-3.5 bg-white border border-slate-200 rounded-[18px] text-sm focus:outline-none focus:ring-2 ${focusRing} focus:border-transparent transition-shadow`} />
              </div>
            </div>

            {/* Contact Number for Business (optional for Student email signup) */}
            <div>
              <label className="block text-sm font-bold text-slate-900 mb-2">
                {isStudent ? "Mobile Number (Optional)" : "Contact Number"}
              </label>
              <div className="flex gap-2">
                <select
                  aria-label="Country code"
                  value={countryCode}
                  onChange={(e) => setCountryCode(e.target.value)}
                  className={`min-h-[48px] px-2.5 bg-slate-50 border border-slate-200 rounded-[18px] text-sm font-bold text-slate-800 focus:outline-none focus:ring-2 ${focusRing} shrink-0`}
                >
                  {COUNTRY_DIAL_CODES.map((c) => (
                    <option key={c.code} value={c.code}>
                      {c.flag} {c.code}
                    </option>
                  ))}
                </select>
                <div className="relative flex-1 min-w-0">
                  <Phone className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-400" />
                  <input required={!isStudent} type="tel" inputMode="numeric" name="phone" placeholder={isStudent ? "10-digit mobile number" : "Enter your contact number"} className={`w-full pl-12 pr-4 py-3.5 bg-white border border-slate-200 rounded-[18px] text-sm focus:outline-none focus:ring-2 ${focusRing} focus:border-transparent transition-shadow`} />
                </div>
              </div>
            </div>

            {/* Location for Business */}
            {!isStudent && (
              <div>
                <label className="block text-sm font-bold text-slate-900 mb-2">Shop Location (City)</label>
                <div className="relative">
                  <MapPin className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-400" />
                  <input required type="text" name="city" placeholder="Enter your city" className={`w-full pl-12 pr-4 py-3.5 bg-white border border-slate-200 rounded-[18px] text-sm focus:outline-none focus:ring-2 ${focusRing} focus:border-transparent transition-shadow`} />
                </div>
              </div>
            )}

            {/* Password */}
            <div>
              <label className="block text-sm font-bold text-slate-900 mb-2">Password</label>
              <div className="relative">
                <div className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-400"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path></svg></div>
                <input required type={showPassword ? "text" : "password"} name="password" placeholder={isStudent ? "Create a password" : "Create a strong password"} className={`w-full pl-12 pr-12 py-3.5 bg-white border border-slate-200 rounded-[18px] text-sm focus:outline-none focus:ring-2 ${focusRing} focus:border-transparent transition-shadow`} />
                <button type="button" onClick={() => setShowPassword(!showPassword)} className="absolute right-4 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600">
                  {showPassword ? <EyeOff className="w-5 h-5" /> : <Eye className="w-5 h-5" />}
                </button>
              </div>
            </div>

            <div>
              <label className="block text-sm font-bold text-slate-900 mb-2">Confirm Password</label>
              <div className="relative">
                <div className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-400"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path></svg></div>
                <input required type={showConfirmPassword ? "text" : "password"} name="confirmPassword" placeholder="Confirm your password" className={`w-full pl-12 pr-12 py-3.5 bg-white border border-slate-200 rounded-[18px] text-sm focus:outline-none focus:ring-2 ${focusRing} focus:border-transparent transition-shadow`} />
                <button type="button" onClick={() => setShowConfirmPassword(!showConfirmPassword)} className="absolute right-4 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600">
                  {showConfirmPassword ? <EyeOff className="w-5 h-5" /> : <Eye className="w-5 h-5" />}
                </button>
              </div>
            </div>

            <div className="flex items-center gap-3 pt-2">
              <input required type="checkbox" name="terms" id="terms" className="w-5 h-5 rounded-md border-slate-300 text-blue-600 focus:ring-blue-500" />
              <label htmlFor="terms" className="text-sm font-medium text-slate-600">
                I agree to the <Link href="/about" className={textColor}>Terms of Service</Link> and <Link href="/about" className={textColor}>Privacy Policy</Link>
              </label>
            </div>

            <button disabled={loading} type="submit" className={`w-full mt-4 py-4 text-white font-bold rounded-2xl shadow-lg transition-all ${primaryColor} ${hoverColor} ${loading ? 'opacity-70 cursor-not-allowed' : 'hover:scale-[1.02]'} flex items-center justify-center`}>
              {loading ? <Spinner /> : "Sign Up"}
            </button>
          </motion.form>
        )}

        {/* Google Signup */}
        {method === "google" && (
          <motion.div key="google-form" initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -20 }} className="space-y-6 text-center">
            <div className="py-8 text-slate-500 font-medium">
              Sign up quickly using your Google account.
            </div>
            <button onClick={handleGoogleSignup} className="w-full py-4 bg-white text-slate-800 font-bold rounded-2xl border border-slate-200 hover:bg-slate-50 shadow-sm transition-all flex items-center justify-center gap-3 hover:scale-[1.02]">
               <svg width="24" height="24" viewBox="0 0 24 24"><path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"/><path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/><path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"/><path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"/></svg>
               Continue with Google
            </button>
          </motion.div>
        )}

        {/* OR Divider */}
        {method !== "google" && (
          <>
            <div className="flex items-center gap-4 mb-8">
              <div className="h-px bg-slate-200 flex-1"></div>
              <span className="text-sm font-medium text-slate-400">or</span>
              <div className="h-px bg-slate-200 flex-1"></div>
            </div>

            <button onClick={handleGoogleSignup} type="button" className="w-full py-3.5 bg-white text-slate-800 font-bold rounded-2xl border border-slate-200 hover:bg-slate-50 shadow-sm transition-all flex items-center justify-center gap-3">
              <svg width="20" height="20" viewBox="0 0 24 24"><path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"/><path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/><path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"/><path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"/></svg>
              Continue with Google
            </button>
          </>
        )}

        <div className="mt-12 text-center text-sm font-medium text-slate-500 pb-12">
          Already have {isStudent ? "an" : "a Business"} account?{" "}
          <Link href={`/auth/login?type=${authType}`} className={`font-bold ${textColor} hover:underline`}>
            Login
          </Link>
        </div>

      </div>
    </AuthContainer>
  );
}

function MethodTab({ label, icon, active, onClick, activeColor }: { label: string, icon: React.ReactNode, active: boolean, onClick: () => void, activeColor: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex-1 flex items-center justify-center gap-2 pb-4 pt-2 font-bold text-sm relative transition-colors ${active ? activeColor : 'text-slate-400 hover:text-slate-600'}`}
    >
      {icon} {label}
      {active && (
        <motion.div layoutId="methodTab" className={`absolute bottom-0 left-0 right-0 h-0.5 rounded-t-full ${activeColor.replace('text-', 'bg-')}`} />
      )}
    </button>
  );
}

function Spinner() {
  return <svg className="animate-spin h-5 w-5 text-white" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path></svg>;
}
