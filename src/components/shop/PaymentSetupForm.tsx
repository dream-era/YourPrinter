"use client";

import { useState, useEffect } from "react";
import { toast } from "sonner";
import {
  Eye,
  EyeOff,
  ShieldCheck,
  CheckCircle2,
  Loader2,
  Copy,
  Info,
  Trash2,
} from "lucide-react";
import { PaymentStatusWidget } from "./PaymentStatusWidget";

function formatApiError(data: any, fallback: string): string {
  if (data?.details && typeof data.details === "object") {
    const fieldErrors = data.details.fieldErrors as Record<string, string[]> | undefined;
    if (fieldErrors) {
      const messages = Object.entries(fieldErrors)
        .flatMap(([, errs]) => (Array.isArray(errs) ? errs : []))
        .filter(Boolean);
      if (messages.length > 0) {
        return messages[0];
      }
    }
    const formErrors = data.details.formErrors as string[] | undefined;
    if (Array.isArray(formErrors) && formErrors.length > 0) {
      return formErrors[0];
    }
  }
  if (typeof data?.details === "string" && data.details.trim()) {
    return data.details;
  }
  if (typeof data?.error === "string" && data.error.trim()) {
    return data.error;
  }
  return fallback;
}

export function PaymentSetupForm({ shopId }: { shopId: string }) {
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [isSavingWebhook, setIsSavingWebhook] = useState(false);
  const [showSecret, setShowSecret] = useState(false);
  const [showWebhook, setShowWebhook] = useState(false);

  const [status, setStatus] = useState<"pending" | "active" | "failed" | "not_configured">(
    "not_configured"
  );
  const [shopStatus, setShopStatus] = useState<string>("active");
  const [mode, setMode] = useState<"test" | "live">("test");
  const [lastError, setLastError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [webhookConfigured, setWebhookConfigured] = useState(false);
  const [webhookPath, setWebhookPath] = useState(`/api/webhooks/razorpay/${shopId}`);

  const [formData, setFormData] = useState({
    merchantName: "",
    razorpayKeyId: "",
    razorpayKeySecret: "",
    webhookSecret: "",
  });

  useEffect(() => {
    async function fetchSettings() {
      try {
        const res = await fetch(`/api/shops/${shopId}/payment-settings`);
        if (res.ok) {
          const data = await res.json();
          const loadedStatus = data.status || "not_configured";
          const loadedWebhook = Boolean(data.webhookConfigured);
          const loadedKeyId = data.keyId || data.razorpay_key_id || "";
          const loadedMerchant = data.merchantName || data.razorpay_merchant_name || "";
          const loadedMode =
            data.mode || (loadedKeyId.startsWith("rzp_live_") ? "live" : "test");

          setStatus(loadedStatus);
          setShopStatus(data.shopStatus || "active");
          setMode(loadedMode);
          setLastError(data.lastVerificationError || data.last_verification_error || null);
          setWebhookConfigured(loadedWebhook);
          if (data.webhookPath) setWebhookPath(data.webhookPath);

          if (loadedStatus === "active" && !loadedWebhook) {
            setNote(
              "Webhook secret is missing. You can configure it later in your Razorpay webhook settings."
            );
          }

          if (loadedMerchant || loadedKeyId) {
            setFormData((prev) => ({
              ...prev,
              merchantName: loadedMerchant,
              razorpayKeyId: loadedKeyId,
            }));
          }
        }
      } catch (e) {
        console.error("Failed to load payment settings", e);
      } finally {
        setIsLoading(false);
      }
    }
    fetchSettings();
  }, [shopId]);

  const fullWebhookUrl =
    typeof window !== "undefined" ? `${window.location.origin}${webhookPath}` : webhookPath;

  const handleCopyWebhookUrl = async () => {
    try {
      await navigator.clipboard.writeText(fullWebhookUrl);
      toast.success("Webhook URL copied to clipboard");
    } catch {
      toast.error("Could not copy URL");
    }
  };

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();

    const trimmedKeyId = formData.razorpayKeyId.trim();
    const trimmedKeySecret = formData.razorpayKeySecret.trim();
    const trimmedWebhook = formData.webhookSecret.trim();

    if (mode === "test" && trimmedKeyId && !trimmedKeyId.startsWith("rzp_test_")) {
      toast.error("Test Mode requires a Key ID starting with rzp_test_.");
      return;
    }
    if (mode === "live" && trimmedKeyId && !trimmedKeyId.startsWith("rzp_live_")) {
      toast.error("Live Mode requires a Key ID starting with rzp_live_.");
      return;
    }

    setIsSaving(true);
    try {
      const res = await fetch(`/api/shops/${shopId}/payment-settings`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          merchantName: formData.merchantName.trim(),
          mode,
          keyId: trimmedKeyId,
          keySecret: trimmedKeySecret,
          webhookSecret: trimmedWebhook ? trimmedWebhook : null,
        }),
      });

      const data = await res.json().catch(() => ({}));

      if (res.ok) {
        toast.success("Payment settings saved and verified successfully!");
        setStatus("active");
        if (data.shopStatus) setShopStatus(data.shopStatus);
        setLastError(null);
        setNote(data.note || null);
        setWebhookConfigured(Boolean(data.webhookConfigured));
        setFormData((prev) => ({ ...prev, razorpayKeySecret: "", webhookSecret: "" }));
      } else {
        const errorMsg = formatApiError(data, "Failed to verify credentials.");
        toast.error(errorMsg);
        if (res.status === 422) {
          setStatus("failed");
          setLastError(errorMsg);
        }
      }
    } catch {
      toast.error("Network error. Please try again.");
    } finally {
      setIsSaving(false);
    }
  }

  async function handleWebhookAction(clear = false) {
    const trimmedWebhook = formData.webhookSecret.trim();
    if (!clear && !trimmedWebhook) {
      toast.error("Enter your Razorpay Webhook Secret first.");
      return;
    }

    setIsSavingWebhook(true);
    try {
      const res = await fetch(`/api/shops/${shopId}/payment-settings`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          clear
            ? { webhookSecret: null, clearWebhookSecret: true }
            : { webhookSecret: trimmedWebhook, clearWebhookSecret: false }
        ),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(formatApiError(data, "Failed to update webhook secret."));
      }

      const configured = Boolean(data.webhookConfigured);
      setWebhookConfigured(configured);
      setNote(
        data.note ||
          (!configured
            ? "Webhook secret is missing. You can configure it later in your Razorpay webhook settings."
            : null)
      );
      setFormData((prev) => ({ ...prev, webhookSecret: "" }));
      toast.success(
        configured
          ? "Webhook secret encrypted and saved!"
          : "Webhook secret removed."
      );
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Failed to update webhook secret");
    } finally {
      setIsSavingWebhook(false);
    }
  }

  if (isLoading) {
    return (
      <div className="flex justify-center p-10">
        <Loader2 className="w-8 h-8 animate-spin text-[#2A5BE9]" />
      </div>
    );
  }

  return (
    <div className="space-y-6 max-w-3xl">
      {/* Information Card */}
      <div className="bg-[#E9F0FF] border border-[#A5B4DE]/50 rounded-2xl p-5 flex gap-4">
        <div className="bg-white p-2.5 rounded-xl h-fit shadow-xs">
          <ShieldCheck className="w-6 h-6 text-[#2A5BE9]" />
        </div>
        <div>
          <h3 className="text-slate-900 font-bold text-base mb-1">Direct Payments to You</h3>
          <p className="text-slate-700 text-sm font-medium leading-relaxed">
            YourPrinter never stores your money. Payments go directly into your own Razorpay
            Business account. Connect either your <strong>Test Mode</strong> or{" "}
            <strong>Live Mode</strong> API credentials below.
          </p>
        </div>
      </div>

      {/* Status Card */}
      <PaymentStatusWidget
        status={status}
        lastError={lastError}
        webhookConfigured={webhookConfigured}
      />

      {status === "active" && shopStatus === "pending" && (
        <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4 flex items-start gap-3 text-xs sm:text-sm text-amber-900">
          <Info className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
          <p className="font-medium leading-relaxed">
            Your Razorpay keys are verified, but this shop listing is still <strong>pending</strong>. Re-submit and save your Key ID and Key Secret below to activate your shop for student discovery.
          </p>
        </div>
      )}

      {note && status === "active" && !webhookConfigured && (
        <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4 flex items-start gap-3 text-xs sm:text-sm text-amber-900">
          <Info className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
          <p className="font-medium leading-relaxed">{note}</p>
        </div>
      )}

      {/* Primary API Credentials Form */}
      <form
        onSubmit={onSubmit}
        className="bg-white border border-slate-200 rounded-3xl p-5 md:p-8 shadow-xs space-y-6"
      >
        <div className="border-b border-slate-100 pb-5">
          <h2 className="text-xl font-bold text-slate-900">1. Razorpay API Credentials</h2>
          <p className="text-sm text-slate-500 mt-1">
            {status === "active"
              ? "Re-enter your Key ID and Key Secret to rotate keys or switch between Test and Live mode."
              : "Enter your Razorpay Key ID and Key Secret to start accepting student payments."}
          </p>
        </div>

        {/* Mode Toggle */}
        <div>
          <label className="block text-sm font-bold text-slate-700 mb-2">
            Razorpay Environment Mode
          </label>
          <div className="grid grid-cols-2 gap-2.5 p-1 bg-slate-100 rounded-2xl">
            <button
              type="button"
              onClick={() => setMode("test")}
              className={`min-h-[44px] rounded-xl text-sm font-bold transition-all ${
                mode === "test"
                  ? "bg-white text-[#2A5BE9] shadow-xs"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              Test Mode (rzp_test_...)
            </button>
            <button
              type="button"
              onClick={() => setMode("live")}
              className={`min-h-[44px] rounded-xl text-sm font-bold transition-all ${
                mode === "live"
                  ? "bg-white text-[#2A5BE9] shadow-xs"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              Live Mode (rzp_live_...)
            </button>
          </div>
        </div>

        <div className="space-y-5">
          <div>
            <label className="block text-sm font-bold text-slate-700 mb-2">
              Business Name (shown to students)
            </label>
            <input
              required
              type="text"
              value={formData.merchantName}
              onChange={(e) => setFormData({ ...formData, merchantName: e.target.value })}
              className="w-full h-12 px-4 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#2A5BE9]/20 focus:border-[#2A5BE9] transition-all font-medium"
              placeholder="e.g. Campus Print Hub"
            />
          </div>

          <div>
            <label className="block text-sm font-bold text-slate-700 mb-2">
              Razorpay Key ID
            </label>
            <input
              required
              type="text"
              value={formData.razorpayKeyId}
              onChange={(e) => {
                const val = e.target.value;
                setFormData({ ...formData, razorpayKeyId: val });
                if (val.trim().startsWith("rzp_live_")) setMode("live");
                if (val.trim().startsWith("rzp_test_")) setMode("test");
              }}
              className="w-full h-12 px-4 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#2A5BE9]/20 focus:border-[#2A5BE9] transition-all font-mono text-sm"
              placeholder={mode === "test" ? "rzp_test_xxxxxxxxxxxx" : "rzp_live_xxxxxxxxxxxx"}
            />
          </div>

          <div>
            <label className="block text-sm font-bold text-slate-700 mb-2">
              Razorpay Key Secret
            </label>
            <div className="relative">
              <input
                required
                type={showSecret ? "text" : "password"}
                value={formData.razorpayKeySecret}
                onChange={(e) => setFormData({ ...formData, razorpayKeySecret: e.target.value })}
                className="w-full h-12 px-4 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#2A5BE9]/20 focus:border-[#2A5BE9] transition-all font-mono text-sm pr-12"
                placeholder={
                  status === "active"
                    ? "Stored securely (enter new Key Secret only to update)"
                    : "Enter your Razorpay Key Secret"
                }
              />
              <button
                type="button"
                aria-label={showSecret ? "Hide key secret" : "Show key secret"}
                onClick={() => setShowSecret(!showSecret)}
                className="absolute right-2 top-1/2 -translate-y-1/2 min-w-[44px] min-h-[44px] flex items-center justify-center text-slate-400 hover:text-slate-600"
              >
                {showSecret ? <EyeOff className="w-5 h-5" /> : <Eye className="w-5 h-5" />}
              </button>
            </div>
          </div>
        </div>

        {/* Optional Webhook Secret (also manageable independently below once active) */}
        <div className="pt-4 border-t border-slate-100 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-base font-bold text-slate-900">
                2. Razorpay Webhook Secret (Optional)
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Required only for background webhook sync when a student closes their browser tab mid-payment.
              </p>
            </div>
            {webhookConfigured ? (
              <span className="text-[11px] font-bold uppercase tracking-wider text-green-700 bg-green-100 px-2.5 py-1 rounded-full flex items-center gap-1 border border-green-200">
                <CheckCircle2 className="w-3.5 h-3.5" /> Webhook secret configured
              </span>
            ) : (
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-600 bg-slate-100 px-2.5 py-1 rounded-full border border-slate-200">
                Not Configured
              </span>
            )}
          </div>

          <div className="rounded-2xl bg-slate-50 border border-slate-200/80 p-3.5 space-y-2 text-xs text-slate-600">
            <p className="font-semibold text-slate-800">
              Where to get your Webhook Secret in Razorpay Dashboard:
            </p>
            <p>
              Go to <strong>Account &amp; Settings &rarr; Webhooks &rarr; Add New Webhook</strong>,
              enable events <code className="bg-white px-1 rounded">payment.captured</code> and{" "}
              <code className="bg-white px-1 rounded">payment.failed</code>, set a secret phrase,
              and paste this endpoint URL:
            </p>
            <div className="flex items-center gap-2 pt-1">
              <code className="flex-1 bg-white border border-slate-200 rounded-xl px-3 py-2 text-[11px] font-mono text-slate-800 truncate">
                {fullWebhookUrl}
              </code>
              <button
                type="button"
                onClick={handleCopyWebhookUrl}
                aria-label="Copy webhook URL"
                className="min-w-[44px] min-h-[44px] px-3 rounded-xl bg-white border border-slate-200 hover:bg-slate-100 text-slate-700 font-bold flex items-center gap-1.5 shrink-0"
              >
                <Copy className="w-4 h-4" />
                Copy
              </button>
            </div>
          </div>

          <div className="relative">
            <input
              type={showWebhook ? "text" : "password"}
              value={formData.webhookSecret}
              onChange={(e) => setFormData({ ...formData, webhookSecret: e.target.value })}
              className="w-full h-12 px-4 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#2A5BE9]/20 focus:border-[#2A5BE9] transition-all font-mono text-sm pr-12"
              placeholder={
                webhookConfigured
                  ? "Webhook secret configured (leave blank to keep existing, or enter new to update)"
                  : "Optional — leave blank if not set up yet"
              }
            />
            <button
              type="button"
              aria-label={showWebhook ? "Hide webhook secret" : "Show webhook secret"}
              onClick={() => setShowWebhook(!showWebhook)}
              className="absolute right-2 top-1/2 -translate-y-1/2 min-w-[44px] min-h-[44px] flex items-center justify-center text-slate-400 hover:text-slate-600"
            >
              {showWebhook ? <EyeOff className="w-5 h-5" /> : <Eye className="w-5 h-5" />}
            </button>
          </div>
        </div>

        <div className="pt-4 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
          {status === "active" && (
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={isSavingWebhook || !formData.webhookSecret.trim()}
                onClick={() => handleWebhookAction(false)}
                className="min-h-[44px] px-4 py-2 rounded-xl border border-[#A5B4DE] bg-[#E9F0FF]/70 hover:bg-[#E9F0FF] text-[#2A5BE9] font-bold text-xs disabled:opacity-50"
              >
                {isSavingWebhook ? "Saving..." : "Save Webhook Secret Only"}
              </button>
              {webhookConfigured && (
                <button
                  type="button"
                  disabled={isSavingWebhook}
                  onClick={() => handleWebhookAction(true)}
                  className="min-h-[44px] px-3 py-2 rounded-xl border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 font-bold text-xs inline-flex items-center gap-1 disabled:opacity-50"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Remove Webhook
                </button>
              )}
            </div>
          )}

          <button
            type="submit"
            disabled={isSaving}
            className="w-full sm:w-auto min-h-[48px] justify-center bg-[#2A5BE9] hover:bg-[#1f4cd9] text-white font-bold px-8 py-3 rounded-xl transition-all flex items-center gap-2 disabled:opacity-70 shadow-sm shadow-[#2A5BE9]/20 ml-auto"
          >
            {isSaving ? (
              <>
                <Loader2 className="w-5 h-5 animate-spin" /> Verifying...
              </>
            ) : (
              "Save & Verify Connection"
            )}
          </button>
        </div>
      </form>
    </div>
  );
}
