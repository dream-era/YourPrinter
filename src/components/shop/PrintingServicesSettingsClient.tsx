"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import {
  fetchWithTimeout,
  getNetworkErrorMessage,
  isAbortError,
  RequestTimeoutError,
} from "@/lib/net/fetch-with-timeout";
import {
  ArrowLeft,
  BookOpen,
  Check,
  CheckCircle2,
  Layers,
  Plus,
  Printer,
  RefreshCw,
  Save,
  Sparkles,
  Trash2,
} from "lucide-react";
import {
  hydratePricingConfig,
  hydrateShopServices,
  mapConfigToScalarColumns,
  pricingConfigSchema,
  type PricingConfig,
  type ShopServicesConfig,
} from "@/lib/validations/pricing";

function ToggleSwitch({
  checked,
  onChange,
  label,
  description,
  disabled,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  description?: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`w-full min-h-[52px] px-4 py-3 rounded-xl border text-left flex items-center justify-between gap-3 transition-all ${
        checked
          ? "bg-[#E9F0FF]/55 border-[#2A5BE9]/40 text-[#111827]"
          : "bg-slate-50/70 border-[#E5EAF5] text-slate-600"
      } ${disabled ? "opacity-50 cursor-not-allowed" : "cursor-pointer hover:border-[#2A5BE9]/60"}`}
    >
      <div className="min-w-0">
        <p className="text-[14px] font-bold leading-tight">{label}</p>
        {description && <p className="text-[12px] text-slate-500 mt-0.5">{description}</p>}
      </div>
      <span
        className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${
          checked ? "bg-[#2A5BE9]" : "bg-slate-300"
        }`}
      >
        <span
          className={`inline-block h-4 w-4 transform rounded-full bg-white shadow-xs transition-transform ${
            checked ? "translate-x-6" : "translate-x-1"
          }`}
        />
      </span>
    </button>
  );
}

function SectionCard({
  icon,
  title,
  subtitle,
  children,
}: {
  icon: React.ReactNode;
  title: string;
  subtitle: string;
  children: React.ReactNode;
}) {
  return (
    <section className="bg-white border border-[#E5EAF5] rounded-[16px] shadow-xs overflow-hidden">
      <div className="px-5 py-4 border-b border-[#E5EAF5] bg-slate-50/60 flex items-start gap-3">
        <div className="w-9 h-9 rounded-xl bg-[#E9F0FF] text-[#2A5BE9] flex items-center justify-center shrink-0 mt-0.5">
          {icon}
        </div>
        <div>
          <h2 className="text-[16px] font-bold text-[#111827]">{title}</h2>
          <p className="text-[13px] text-slate-500 mt-0.5">{subtitle}</p>
        </div>
      </div>
      <div className="p-5 space-y-5">{children}</div>
    </section>
  );
}

function CurrencyInput({
  label,
  value,
  onChange,
  min = 0,
  step = "0.50",
  suffix = "₹",
  disabled = false,
}: {
  label: string;
  value: string;
  onChange: (val: string) => void;
  min?: number;
  step?: string;
  suffix?: string;
  disabled?: boolean;
}) {
  return (
    <label className="block">
      <span className="block text-[12px] font-bold text-slate-600 mb-1.5">{label}</span>
      <div className="relative flex items-center">
        <span className="absolute left-3 text-[13px] font-bold text-slate-400 pointer-events-none">
          {suffix}
        </span>
        <input
          type="number"
          min={min}
          step={step}
          disabled={disabled}
          value={value}
          onChange={(e) => {
            onChange(e.target.value);
          }}
          onBlur={(e) => {
            const parsed = Number(e.target.value);
            if (!Number.isFinite(parsed) || parsed < min) {
              onChange(suffix === "%" ? String(Math.round(min)) : min.toFixed(2));
            } else {
              onChange(suffix === "%" ? String(Math.round(parsed)) : parsed.toFixed(2));
            }
          }}
          className="w-full min-h-[44px] pl-7 pr-3 rounded-xl border border-[#E5EAF5] bg-white text-[14px] font-bold text-[#111827] focus:outline-none focus:border-[#2A5BE9] focus:ring-2 focus:ring-[#2A5BE9]/15"
        />
      </div>
    </label>
  );
}

export function PrintingServicesSettingsClient({
  shopId,
  isOwner = true,
}: {
  shopId: string;
  isOwner?: boolean;
}) {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [baseConfig, setBaseConfig] = useState<PricingConfig | null>(null);
  const [services, setServices] = useState<ShopServicesConfig | null>(null);
  const [savedSnapshot, setSavedSnapshot] = useState<string>("");
  const [newSoftType, setNewSoftType] = useState("");
  const [newHardType, setNewHardType] = useState("");
  const [newPhotoDim, setNewPhotoDim] = useState("");

  const mountedRef = useRef(true);
  const abortControllerRef = useRef<AbortController | null>(null);
  const inFlightRef = useRef(false);
  const hasLoadedRef = useRef(false);
  const isDirtyRef = useRef(false);

  const currentSnapshot = useMemo(() => {
    if (!baseConfig || !services) return "";
    return JSON.stringify({ print: baseConfig.print, services });
  }, [baseConfig, services]);

  const isDirty = Boolean(savedSnapshot && currentSnapshot && savedSnapshot !== currentSnapshot);
  isDirtyRef.current = isDirty;

  const fetchSettings = useCallback(async ({ preserveUnsaved = false }: { preserveUnsaved?: boolean } = {}) => {
    if (inFlightRef.current) return null;
    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;
    inFlightRef.current = true;

    if (!hasLoadedRef.current && mountedRef.current) {
      setLoading(true);
      setLoadError(null);
    }

    try {
      const res = await fetchWithTimeout(`/api/shops/${shopId}/pricing`, {
        cache: "no-store",
        signal: controller.signal,
        timeoutMs: 10_000,
        timeoutMessage: "Printing services took too long to load. Please retry.",
      });
      const data = await res.json().catch(() => ({}));
      if (!mountedRef.current || controller.signal.aborted) return null;

      if (!res.ok) {
        throw new Error(data.error || "Unable to load printing services configuration.");
      }

      const row = (data.pricing || {}) as Record<string, unknown>;
      const hydratedConfig = hydratePricingConfig(row);
      const hydratedServices = hydrateShopServices(row);
      const snapshot = JSON.stringify({
        print: hydratedConfig.print,
        services: hydratedServices,
      });

      hasLoadedRef.current = true;
      setLoadError(null);
      setSavedSnapshot(snapshot);
      if (!preserveUnsaved || !isDirtyRef.current) {
        setBaseConfig(hydratedConfig);
        setServices(hydratedServices);
      }
      return snapshot;
    } catch (err) {
      if (isAbortError(err) || !mountedRef.current) return null;
      const msg = getNetworkErrorMessage(err, "Failed to load printing services");
      if (!hasLoadedRef.current) {
        setLoadError(msg);
      }
      toast.error(msg);
      return null;
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
      inFlightRef.current = false;
      if (mountedRef.current) {
        setLoading(false);
      }
    }
  }, [shopId]);

  useEffect(() => {
    mountedRef.current = true;
    fetchSettings();

    const handleResumeRecovery = () => {
      if (!mountedRef.current || inFlightRef.current) return;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      if (!hasLoadedRef.current) {
        fetchSettings({ preserveUnsaved: true });
      }
    };

    document.addEventListener("visibilitychange", handleResumeRecovery);
    window.addEventListener("pageshow", handleResumeRecovery);

    return () => {
      mountedRef.current = false;
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
      inFlightRef.current = false;
      document.removeEventListener("visibilitychange", handleResumeRecovery);
      window.removeEventListener("pageshow", handleResumeRecovery);
    };
  }, [fetchSettings]);

  const validationError = useMemo(() => {
    if (!services) return null;
    if (!services.standard.bw && !services.standard.color) {
      return "At least one color mode (B&W or Color Printing) must remain enabled.";
    }
    if (!services.standard.singleSide && !services.standard.doubleSide) {
      return "At least one side mode (Single Side or Double Side) must remain enabled.";
    }
    if (!services.standard.a4 && !services.standard.a3) {
      return "At least one paper size (A4 or A3) must remain enabled.";
    }
    if (!services.standard.portrait && !services.standard.landscape) {
      return "At least one orientation (Portrait or Landscape) must remain enabled.";
    }
    if (
      services.binding.spiral.enabled &&
      !services.binding.spiral.plasticEnabled &&
      !services.binding.spiral.metalEnabled
    ) {
      return "Enable Plastic or Metal option for Spiral Binding.";
    }
    if (
      services.additional.lamination.enabled &&
      !services.additional.lamination.a4Enabled &&
      !services.additional.lamination.a3Enabled
    ) {
      return "Enable A4 or A3 size for Lamination.";
    }
    if (
      services.additional.passportPhoto.enabled &&
      services.additional.passportPhoto.dimensions.length === 0
    ) {
      return "Select at least one Passport Photo size.";
    }
    if (
      services.additional.passportPhoto.enabled &&
      !services.additional.passportPhoto.glossyEnabled &&
      !services.additional.passportPhoto.matteEnabled
    ) {
      return "Enable Glossy or Matte finish for Passport Photo Printing.";
    }
    if (
      services.additional.passportPhoto.enabled &&
      services.additional.passportPhoto.packages.length === 0
    ) {
      return "Add at least one Passport-size Photo package or disable the service.";
    }
    return null;
  }, [services]);

  const updateStandardFlag = (key: keyof ShopServicesConfig["standard"], val: boolean) => {
    setServices((prev) =>
      prev
        ? {
            ...prev,
            standard: { ...prev.standard, [key]: val },
          }
        : prev
    );
  };

  const updateRate = (
    color: "bw" | "color",
    field: "a4_single" | "a4_double" | "a3_single" | "a3_double",
    val: string
  ) => {
    setBaseConfig((prev) =>
      prev
        ? {
            ...prev,
            print: {
              ...prev.print,
              [color]: {
                ...prev.print[color],
                [field]: val,
              },
            },
          }
        : prev
    );
  };

  const handleSave = async () => {
    if (!baseConfig || !services || saving || loading) return;
    if (validationError) {
      toast.error(validationError);
      return;
    }

    setSaving(true);
    try {
      const mergedConfig: PricingConfig = {
        ...baseConfig,
        binding: {
          ...baseConfig.binding,
          spiral: services.binding.spiral.enabled
            ? services.binding.spiral.plasticEnabled
              ? services.binding.spiral.plasticPrice
              : services.binding.spiral.metalPrice
            : baseConfig.binding.spiral,
          soft: services.binding.soft.enabled
            ? services.binding.soft.price
            : baseConfig.binding.soft,
          hard: services.binding.hard.enabled
            ? services.binding.hard.price
            : baseConfig.binding.hard,
        },
        lamination: {
          ...baseConfig.lamination,
          a4: services.additional.lamination.a4Price,
          a3: services.additional.lamination.a3Price,
        },
        urgent: {
          ...baseConfig.urgent,
          enabled: services.extras.urgent.enabled,
          charge:
            services.extras.urgent.mode === "percent"
              ? services.extras.urgent.percent
              : baseConfig.urgent.charge,
        },
        rules: {
          ...baseConfig.rules,
          acceptColor: services.standard.color,
          acceptBinding:
            services.binding.spiral.enabled ||
            services.binding.soft.enabled ||
            services.binding.hard.enabled,
          acceptLam: services.additional.lamination.enabled,
        },
        services,
      };

      const parsed = pricingConfigSchema.safeParse(mergedConfig);
      if (!parsed.success) {
        toast.error(parsed.error.issues[0]?.message || "Invalid printing configuration");
        return;
      }

      const scalar = mapConfigToScalarColumns(parsed.data);
      const res = await fetchWithTimeout(`/api/shops/${shopId}/pricing`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...scalar,
          config: parsed.data,
        }),
        timeoutMs: 10_000,
        timeoutMessage: "Save timed out. Checking server state while keeping your edits...",
      });

      const resData = await res.json().catch(() => ({}));
      if (!mountedRef.current) return;
      if (!res.ok) {
        throw new Error(resData.error || "Failed to save printing services");
      }

      const savedRow = (resData.pricing || {}) as Record<string, unknown>;
      const nextConfig = hydratePricingConfig(savedRow);
      const nextServices = hydrateShopServices(savedRow);
      setBaseConfig(nextConfig);
      setServices(nextServices);
      setSavedSnapshot(JSON.stringify({ print: nextConfig.print, services: nextServices }));
      toast.success("Printing services and prices updated!");
    } catch (err) {
      if (err instanceof RequestTimeoutError) {
        const submittedSnapshot = currentSnapshot;
        const authoritativeSnapshot = await fetchSettings({ preserveUnsaved: true });
        if (authoritativeSnapshot && authoritativeSnapshot === submittedSnapshot) {
          toast.success("Printing services confirmed saved on server!");
          return;
        }
      }
      if (mountedRef.current) {
        toast.error(getNetworkErrorMessage(err, "Failed to save printing services"));
      }
    } finally {
      if (mountedRef.current) {
        setSaving(false);
      }
    }
  };

  if (loading) {
    return (
      <div className="max-w-4xl mx-auto px-4 md:px-8 py-8 space-y-6">
        <div className="h-10 w-64 bg-slate-200 rounded-xl animate-pulse" />
        <div className="h-64 bg-slate-100 rounded-2xl animate-pulse" />
        <div className="h-64 bg-slate-100 rounded-2xl animate-pulse" />
      </div>
    );
  }

  if (loadError || !baseConfig || !services) {
    return (
      <div className="max-w-2xl mx-auto px-4 py-16 text-center space-y-4">
        <p className="text-[16px] font-bold text-[#111827]">
          {loadError || "Unable to load printing services."}
        </p>
        <button
          type="button"
          onClick={() => fetchSettings()}
          className="inline-flex items-center gap-2 min-h-[44px] px-5 py-2.5 rounded-xl bg-[#2A5BE9] text-white font-bold text-[14px]"
        >
          <RefreshCw className="w-4 h-4" />
          Retry
        </button>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#E9F0FF]/45 pb-28">
      <div className="max-w-4xl mx-auto px-4 md:px-8 py-6 md:py-8 space-y-6">
        {/* Top bar */}
        <div className="bg-white border border-[#E5EAF5] rounded-[16px] p-5 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <Link
              href="/shop/settings"
              className="inline-flex items-center gap-1.5 text-[13px] font-bold text-[#2A5BE9] hover:underline"
            >
              <ArrowLeft className="w-4 h-4" />
              Back to Settings
            </Link>
            <h1 className="text-[22px] md:text-[26px] font-black text-[#111827] tracking-tight">
              Printing Services
            </h1>
            <p className="text-[13px] md:text-[14px] text-slate-500">
              Enable only the printing capabilities your shop offers and set their prices. Students
              only see active options.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <Link
              href="/shop/pricing"
              className="min-h-[44px] px-4 py-2 rounded-xl border border-[#E5EAF5] bg-white text-[13px] font-bold text-[#111827] hover:bg-slate-50 flex items-center justify-center"
            >
              Full Price Matrix
            </Link>
            {isOwner && (
              <button
                type="button"
                disabled={saving || Boolean(validationError)}
                onClick={handleSave}
                className="min-h-[44px] px-5 py-2 rounded-xl bg-[#2A5BE9] hover:bg-[#1E4AD1] disabled:opacity-50 text-white text-[14px] font-bold flex items-center gap-2 shadow-sm transition-colors"
              >
                {saving ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                {saving ? "Saving..." : "Save Services"}
              </button>
            )}
          </div>
        </div>

        {!isOwner && (
          <div className="bg-amber-50 border border-amber-200 rounded-xl px-4 py-3 text-[13px] font-semibold text-amber-800">
            Read-only view: Only the shop owner can modify printing service offerings and prices.
          </div>
        )}

        {validationError && (
          <div className="bg-red-50 border border-red-200 rounded-xl px-4 py-3 text-[13px] font-semibold text-red-700">
            {validationError}
          </div>
        )}

        {/* A. STANDARD PRINTING */}
        <SectionCard
          icon={<Printer className="w-5 h-5" />}
          title="A. Standard Printing"
          subtitle="Toggle supported print modes, paper sizes, quality, and orientation."
        >
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <ToggleSwitch
              label="B&W Printing"
              description="Black & white laser/inkjet printing"
              checked={services.standard.bw}
              onChange={(v) => updateStandardFlag("bw", v)}
              disabled={!isOwner}
            />
            <ToggleSwitch
              label="Color Printing"
              description="Full-color page printing"
              checked={services.standard.color}
              onChange={(v) => updateStandardFlag("color", v)}
              disabled={!isOwner}
            />
            <ToggleSwitch
              label="Single Side"
              description="One page per sheet"
              checked={services.standard.singleSide}
              onChange={(v) => updateStandardFlag("singleSide", v)}
              disabled={!isOwner}
            />
            <ToggleSwitch
              label="Double Side"
              description="Front & back duplex printing"
              checked={services.standard.doubleSide}
              onChange={(v) => updateStandardFlag("doubleSide", v)}
              disabled={!isOwner}
            />
            <ToggleSwitch
              label="A4 Paper"
              description="Standard 210 x 297 mm sheets"
              checked={services.standard.a4}
              onChange={(v) => updateStandardFlag("a4", v)}
              disabled={!isOwner}
            />
            <ToggleSwitch
              label="A3 Paper"
              description="Large format 297 x 420 mm sheets"
              checked={services.standard.a3}
              onChange={(v) => updateStandardFlag("a3", v)}
              disabled={!isOwner}
            />
            <ToggleSwitch
              label="Portrait"
              description="Vertical page orientation"
              checked={services.standard.portrait}
              onChange={(v) => updateStandardFlag("portrait", v)}
              disabled={!isOwner}
            />
            <ToggleSwitch
              label="Landscape"
              description="Horizontal page orientation"
              checked={services.standard.landscape}
              onChange={(v) => updateStandardFlag("landscape", v)}
              disabled={!isOwner}
            />
          </div>

          <div className="pt-4 border-t border-[#E5EAF5] space-y-4">
            <h3 className="text-[13px] font-bold uppercase tracking-wider text-slate-500">
              Per-Page Sheet Rates
            </h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {services.standard.bw && (
                <div className="p-4 rounded-xl bg-slate-50 border border-[#E5EAF5] space-y-3">
                  <p className="text-[13px] font-bold text-[#111827]">B&W Page Rates</p>
                  <div className="grid grid-cols-2 gap-3">
                    {services.standard.a4 && services.standard.singleSide && (
                      <CurrencyInput
                        label="A4 Single"
                        value={baseConfig.print.bw.a4_single}
                        onChange={(v) => updateRate("bw", "a4_single", v)}
                        min={0.5}
                      />
                    )}
                    {services.standard.a4 && services.standard.doubleSide && (
                      <CurrencyInput
                        label="A4 Double"
                        value={baseConfig.print.bw.a4_double}
                        onChange={(v) => updateRate("bw", "a4_double", v)}
                        min={0.5}
                      />
                    )}
                    {services.standard.a3 && services.standard.singleSide && (
                      <CurrencyInput
                        label="A3 Single"
                        value={baseConfig.print.bw.a3_single}
                        onChange={(v) => updateRate("bw", "a3_single", v)}
                        min={0.5}
                      />
                    )}
                    {services.standard.a3 && services.standard.doubleSide && (
                      <CurrencyInput
                        label="A3 Double"
                        value={baseConfig.print.bw.a3_double}
                        onChange={(v) => updateRate("bw", "a3_double", v)}
                        min={0.5}
                      />
                    )}
                  </div>
                </div>
              )}

              {services.standard.color && (
                <div className="p-4 rounded-xl bg-[#E9F0FF]/40 border border-[#A5B4DE]/50 space-y-3">
                  <p className="text-[13px] font-bold text-[#2A5BE9]">Color Page Rates</p>
                  <div className="grid grid-cols-2 gap-3">
                    {services.standard.a4 && services.standard.singleSide && (
                      <CurrencyInput
                        label="A4 Single"
                        value={baseConfig.print.color.a4_single}
                        onChange={(v) => updateRate("color", "a4_single", v)}
                        min={0.5}
                      />
                    )}
                    {services.standard.a4 && services.standard.doubleSide && (
                      <CurrencyInput
                        label="A4 Double"
                        value={baseConfig.print.color.a4_double}
                        onChange={(v) => updateRate("color", "a4_double", v)}
                        min={0.5}
                      />
                    )}
                    {services.standard.a3 && services.standard.singleSide && (
                      <CurrencyInput
                        label="A3 Single"
                        value={baseConfig.print.color.a3_single}
                        onChange={(v) => updateRate("color", "a3_single", v)}
                        min={0.5}
                      />
                    )}
                    {services.standard.a3 && services.standard.doubleSide && (
                      <CurrencyInput
                        label="A3 Double"
                        value={baseConfig.print.color.a3_double}
                        onChange={(v) => updateRate("color", "a3_double", v)}
                        min={0.5}
                      />
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        </SectionCard>

        {/* B. BINDING & FINISHING */}
        <SectionCard
          icon={<BookOpen className="w-5 h-5" />}
          title="B. Binding & Finishing"
          subtitle="Configure spiral, soft, and hard binding options along with price per document."
        >
          {/* Spiral Binding */}
          <div className="space-y-3">
            <ToggleSwitch
              label="Spiral Binding"
              description="Plastic coil or metal wire spiral binding"
              checked={services.binding.spiral.enabled}
              disabled={!isOwner}
              onChange={(v) =>
                setServices((prev) =>
                  prev
                    ? {
                        ...prev,
                        binding: {
                          ...prev.binding,
                          spiral: { ...prev.binding.spiral, enabled: v },
                        },
                      }
                    : prev
                )
              }
            />
            {services.binding.spiral.enabled && (
              <div className="ml-2 pl-4 border-l-2 border-[#2A5BE9]/30 grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
                <div className="p-3.5 rounded-xl bg-slate-50 border border-[#E5EAF5] space-y-3">
                  <label className="flex items-center gap-2.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={services.binding.spiral.plasticEnabled}
                      disabled={!isOwner}
                      onChange={(e) =>
                        setServices((prev) =>
                          prev
                            ? {
                                ...prev,
                                binding: {
                                  ...prev.binding,
                                  spiral: {
                                    ...prev.binding.spiral,
                                    plasticEnabled: e.target.checked,
                                  },
                                },
                              }
                            : prev
                        )
                      }
                      className="w-4 h-4 accent-[#2A5BE9]"
                    />
                    <span className="text-[14px] font-bold text-[#111827]">Plastic Spiral</span>
                  </label>
                  {services.binding.spiral.plasticEnabled && (
                    <CurrencyInput
                      label="Price per document"
                      value={services.binding.spiral.plasticPrice}
                      onChange={(v) =>
                        setServices((prev) =>
                          prev
                            ? {
                                ...prev,
                                binding: {
                                  ...prev.binding,
                                  spiral: { ...prev.binding.spiral, plasticPrice: v },
                                },
                              }
                            : prev
                        )
                      }
                    />
                  )}
                </div>

                <div className="p-3.5 rounded-xl bg-slate-50 border border-[#E5EAF5] space-y-3">
                  <label className="flex items-center gap-2.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={services.binding.spiral.metalEnabled}
                      disabled={!isOwner}
                      onChange={(e) =>
                        setServices((prev) =>
                          prev
                            ? {
                                ...prev,
                                binding: {
                                  ...prev.binding,
                                  spiral: {
                                    ...prev.binding.spiral,
                                    metalEnabled: e.target.checked,
                                  },
                                },
                              }
                            : prev
                        )
                      }
                      className="w-4 h-4 accent-[#2A5BE9]"
                    />
                    <span className="text-[14px] font-bold text-[#111827]">Metal Spiral</span>
                  </label>
                  {services.binding.spiral.metalEnabled && (
                    <CurrencyInput
                      label="Price per document"
                      value={services.binding.spiral.metalPrice}
                      onChange={(v) =>
                        setServices((prev) =>
                          prev
                            ? {
                                ...prev,
                                binding: {
                                  ...prev.binding,
                                  spiral: { ...prev.binding.spiral, metalPrice: v },
                                },
                              }
                            : prev
                        )
                      }
                    />
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Soft Binding */}
          <div className="space-y-3 pt-2 border-t border-[#E5EAF5]">
            <ToggleSwitch
              label="Soft Binding"
              description="Perfect glue bind, tape bind, or soft paper cover"
              checked={services.binding.soft.enabled}
              disabled={!isOwner}
              onChange={(v) =>
                setServices((prev) =>
                  prev
                    ? {
                        ...prev,
                        binding: {
                          ...prev.binding,
                          soft: { ...prev.binding.soft, enabled: v },
                        },
                      }
                    : prev
                )
              }
            />
            {services.binding.soft.enabled && (
              <div className="ml-2 pl-4 border-l-2 border-[#2A5BE9]/30 space-y-3 pt-1">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-end">
                  <CurrencyInput
                    label="Price per document"
                    value={services.binding.soft.price}
                    onChange={(v) =>
                      setServices((prev) =>
                        prev
                          ? {
                              ...prev,
                              binding: {
                                ...prev.binding,
                                soft: { ...prev.binding.soft, price: v },
                              },
                            }
                          : prev
                      )
                    }
                  />
                  {isOwner && (
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={newSoftType}
                        onChange={(e) => setNewSoftType(e.target.value)}
                        placeholder="Add type (e.g. Matte Cover)"
                        className="flex-1 min-h-[44px] px-3 rounded-xl border border-[#E5EAF5] text-[13px] font-medium"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          const trimmed = newSoftType.trim();
                          if (!trimmed) return;
                          setServices((prev) =>
                            prev && !prev.binding.soft.types.includes(trimmed)
                              ? {
                                  ...prev,
                                  binding: {
                                    ...prev.binding,
                                    soft: {
                                      ...prev.binding.soft,
                                      types: [...prev.binding.soft.types, trimmed],
                                    },
                                  },
                                }
                              : prev
                          );
                          setNewSoftType("");
                        }}
                        className="min-h-[44px] px-3.5 rounded-xl bg-[#E9F0FF] text-[#2A5BE9] font-bold text-[13px] flex items-center gap-1"
                      >
                        <Plus className="w-4 h-4" />
                        Add
                      </button>
                    </div>
                  )}
                </div>
                <div className="flex flex-wrap gap-2">
                  {services.binding.soft.types.map((t) => (
                    <span
                      key={t}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-100 text-[12px] font-bold text-slate-700"
                    >
                      {t}
                      {isOwner && services.binding.soft.types.length > 1 && (
                        <button
                          type="button"
                          onClick={() =>
                            setServices((prev) =>
                              prev
                                ? {
                                    ...prev,
                                    binding: {
                                      ...prev.binding,
                                      soft: {
                                        ...prev.binding.soft,
                                        types: prev.binding.soft.types.filter((x) => x !== t),
                                      },
                                    },
                                  }
                                : prev
                            )
                          }
                          className="text-slate-400 hover:text-red-500"
                          aria-label={`Remove ${t}`}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Hard Binding */}
          <div className="space-y-3 pt-2 border-t border-[#E5EAF5]">
            <ToggleSwitch
              label="Hard Binding"
              description="Rexine hardcover, thesis binding, or embossed book binding"
              checked={services.binding.hard.enabled}
              disabled={!isOwner}
              onChange={(v) =>
                setServices((prev) =>
                  prev
                    ? {
                        ...prev,
                        binding: {
                          ...prev.binding,
                          hard: { ...prev.binding.hard, enabled: v },
                        },
                      }
                    : prev
                )
              }
            />
            {services.binding.hard.enabled && (
              <div className="ml-2 pl-4 border-l-2 border-[#2A5BE9]/30 space-y-3 pt-1">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-end">
                  <CurrencyInput
                    label="Price per document"
                    value={services.binding.hard.price}
                    onChange={(v) =>
                      setServices((prev) =>
                        prev
                          ? {
                              ...prev,
                              binding: {
                                ...prev.binding,
                                hard: { ...prev.binding.hard, price: v },
                              },
                            }
                          : prev
                      )
                    }
                  />
                  {isOwner && (
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={newHardType}
                        onChange={(e) => setNewHardType(e.target.value)}
                        placeholder="Add type (e.g. Gold Foil)"
                        className="flex-1 min-h-[44px] px-3 rounded-xl border border-[#E5EAF5] text-[13px] font-medium"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          const trimmed = newHardType.trim();
                          if (!trimmed) return;
                          setServices((prev) =>
                            prev && !prev.binding.hard.types.includes(trimmed)
                              ? {
                                  ...prev,
                                  binding: {
                                    ...prev.binding,
                                    hard: {
                                      ...prev.binding.hard,
                                      types: [...prev.binding.hard.types, trimmed],
                                    },
                                  },
                                }
                              : prev
                          );
                          setNewHardType("");
                        }}
                        className="min-h-[44px] px-3.5 rounded-xl bg-[#E9F0FF] text-[#2A5BE9] font-bold text-[13px] flex items-center gap-1"
                      >
                        <Plus className="w-4 h-4" />
                        Add
                      </button>
                    </div>
                  )}
                </div>
                <div className="flex flex-wrap gap-2">
                  {services.binding.hard.types.map((t) => (
                    <span
                      key={t}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-100 text-[12px] font-bold text-slate-700"
                    >
                      {t}
                      {isOwner && services.binding.hard.types.length > 1 && (
                        <button
                          type="button"
                          onClick={() =>
                            setServices((prev) =>
                              prev
                                ? {
                                    ...prev,
                                    binding: {
                                      ...prev.binding,
                                      hard: {
                                        ...prev.binding.hard,
                                        types: prev.binding.hard.types.filter((x) => x !== t),
                                      },
                                    },
                                  }
                                : prev
                            )
                          }
                          className="text-slate-400 hover:text-red-500"
                          aria-label={`Remove ${t}`}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>
        </SectionCard>

        {/* C. ADDITIONAL SERVICES */}
        <SectionCard
          icon={<Layers className="w-5 h-5" />}
          title="C. Additional Services"
          subtitle="Toggle extra add-on services and configure dynamic per-sheet, cover, or photo packages."
        >
          {/* Lamination */}
          <div className="space-y-3">
            <ToggleSwitch
              label="Lamination"
              description="Protective glossy/matte plastic sheet lamination"
              checked={services.additional.lamination.enabled}
              disabled={!isOwner}
              onChange={(v) =>
                setServices((prev) =>
                  prev
                    ? {
                        ...prev,
                        additional: {
                          ...prev.additional,
                          lamination: { ...prev.additional.lamination, enabled: v },
                        },
                      }
                    : prev
                )
              }
            />
            {services.additional.lamination.enabled && (
              <div className="ml-2 pl-4 border-l-2 border-[#2A5BE9]/30 grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="p-3.5 rounded-xl bg-slate-50 border border-[#E5EAF5] space-y-3">
                  <label className="flex items-center gap-2.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={services.additional.lamination.a4Enabled}
                      disabled={!isOwner}
                      onChange={(e) =>
                        setServices((prev) =>
                          prev
                            ? {
                                ...prev,
                                additional: {
                                  ...prev.additional,
                                  lamination: {
                                    ...prev.additional.lamination,
                                    a4Enabled: e.target.checked,
                                  },
                                },
                              }
                            : prev
                        )
                      }
                      className="w-4 h-4 accent-[#2A5BE9]"
                    />
                    <span className="text-[14px] font-bold text-[#111827]">A4 Lamination</span>
                  </label>
                  {services.additional.lamination.a4Enabled && (
                    <CurrencyInput
                      label="Price per sheet"
                      value={services.additional.lamination.a4Price}
                      onChange={(v) =>
                        setServices((prev) =>
                          prev
                            ? {
                                ...prev,
                                additional: {
                                  ...prev.additional,
                                  lamination: {
                                    ...prev.additional.lamination,
                                    a4Price: v,
                                  },
                                },
                              }
                            : prev
                        )
                      }
                    />
                  )}
                </div>

                <div className="p-3.5 rounded-xl bg-slate-50 border border-[#E5EAF5] space-y-3">
                  <label className="flex items-center gap-2.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={services.additional.lamination.a3Enabled}
                      disabled={!isOwner}
                      onChange={(e) =>
                        setServices((prev) =>
                          prev
                            ? {
                                ...prev,
                                additional: {
                                  ...prev.additional,
                                  lamination: {
                                    ...prev.additional.lamination,
                                    a3Enabled: e.target.checked,
                                  },
                                },
                              }
                            : prev
                        )
                      }
                      className="w-4 h-4 accent-[#2A5BE9]"
                    />
                    <span className="text-[14px] font-bold text-[#111827]">A3 Lamination</span>
                  </label>
                  {services.additional.lamination.a3Enabled && (
                    <CurrencyInput
                      label="Price per sheet"
                      value={services.additional.lamination.a3Price}
                      onChange={(v) =>
                        setServices((prev) =>
                          prev
                            ? {
                                ...prev,
                                additional: {
                                  ...prev.additional,
                                  lamination: {
                                    ...prev.additional.lamination,
                                    a3Price: v,
                                  },
                                },
                              }
                            : prev
                        )
                      }
                    />
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Passport-size Photo */}
          <div className="space-y-3 pt-2 border-t border-[#E5EAF5]">
            <ToggleSwitch
              label="Passport-size Photo"
              description="Let students upload a photo and order passport print packs"
              checked={services.additional.passportPhoto.enabled}
              disabled={!isOwner}
              onChange={(v) =>
                setServices((prev) =>
                  prev
                    ? {
                        ...prev,
                        additional: {
                          ...prev.additional,
                          passportPhoto: { ...prev.additional.passportPhoto, enabled: v },
                        },
                      }
                    : prev
                )
              }
            />
            {services.additional.passportPhoto.enabled && (
              <div className="ml-2 pl-4 border-l-2 border-[#2A5BE9]/30 space-y-4">
                {/* Supported Photo Dimensions */}
                <div className="p-3.5 rounded-xl bg-slate-50 border border-[#E5EAF5] space-y-2.5">
                  <span className="block text-[12px] font-bold text-slate-600">
                    Supported Photo Dimensions
                  </span>
                  <div className="flex flex-wrap gap-2">
                    {services.additional.passportPhoto.dimensions.map((dim) => (
                      <span
                        key={dim}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-[#A5B4DE]/60 text-[12px] font-bold text-[#111827]"
                      >
                        {dim}
                        {isOwner && services.additional.passportPhoto.dimensions.length > 1 && (
                          <button
                            type="button"
                            onClick={() =>
                              setServices((prev) =>
                                prev
                                  ? {
                                      ...prev,
                                      additional: {
                                        ...prev.additional,
                                        passportPhoto: {
                                          ...prev.additional.passportPhoto,
                                          dimensions:
                                            prev.additional.passportPhoto.dimensions.filter(
                                              (d) => d !== dim
                                            ),
                                        },
                                      },
                                    }
                                  : prev
                              )
                            }
                            className="text-slate-400 hover:text-red-500"
                            aria-label={`Remove ${dim}`}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </span>
                    ))}
                  </div>
                  {isOwner && (
                    <div className="flex flex-wrap gap-2 pt-1">
                      {["35 × 45 mm", "2 × 2 inch", "35 × 35 mm"].map((preset) => {
                        const exists = services.additional.passportPhoto.dimensions.includes(preset);
                        if (exists) return null;
                        return (
                          <button
                            key={preset}
                            type="button"
                            onClick={() =>
                              setServices((prev) =>
                                prev
                                  ? {
                                      ...prev,
                                      additional: {
                                        ...prev.additional,
                                        passportPhoto: {
                                          ...prev.additional.passportPhoto,
                                          dimensions: [
                                            ...prev.additional.passportPhoto.dimensions,
                                            preset,
                                          ],
                                        },
                                      },
                                    }
                                  : prev
                              )
                            }
                            className="min-h-[34px] px-2.5 rounded-lg border border-dashed border-[#2A5BE9]/50 text-[#2A5BE9] text-[12px] font-bold"
                          >
                            + {preset}
                          </button>
                        );
                      })}
                      <div className="flex gap-2 flex-1 min-w-[200px]">
                        <input
                          type="text"
                          value={newPhotoDim}
                          onChange={(e) => setNewPhotoDim(e.target.value)}
                          placeholder="Custom size (e.g. 25 × 35 mm)"
                          className="flex-1 min-h-[38px] px-3 rounded-xl border border-[#E5EAF5] bg-white text-[12px] font-medium"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            const trimmed = newPhotoDim.trim();
                            if (!trimmed) return;
                            setServices((prev) =>
                              prev &&
                              !prev.additional.passportPhoto.dimensions.includes(trimmed)
                                ? {
                                    ...prev,
                                    additional: {
                                      ...prev.additional,
                                      passportPhoto: {
                                        ...prev.additional.passportPhoto,
                                        dimensions: [
                                          ...prev.additional.passportPhoto.dimensions,
                                          trimmed,
                                        ],
                                      },
                                    },
                                  }
                                : prev
                            );
                            setNewPhotoDim("");
                          }}
                          className="min-h-[38px] px-3 rounded-xl bg-[#E9F0FF] text-[#2A5BE9] text-[12px] font-bold"
                        >
                          Add Size
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                {/* Paper Finish */}
                <div className="p-3.5 rounded-xl bg-slate-50 border border-[#E5EAF5] space-y-2">
                  <span className="block text-[12px] font-bold text-slate-600">
                    Available Paper Finish
                  </span>
                  <div className="flex flex-wrap gap-4">
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={services.additional.passportPhoto.glossyEnabled}
                        disabled={!isOwner}
                        onChange={(e) =>
                          setServices((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  additional: {
                                    ...prev.additional,
                                    passportPhoto: {
                                      ...prev.additional.passportPhoto,
                                      glossyEnabled: e.target.checked,
                                    },
                                  },
                                }
                              : prev
                          )
                        }
                        className="w-4 h-4 accent-[#2A5BE9]"
                      />
                      <span className="text-[13px] font-bold text-[#111827]">Glossy Finish</span>
                    </label>
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={services.additional.passportPhoto.matteEnabled}
                        disabled={!isOwner}
                        onChange={(e) =>
                          setServices((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  additional: {
                                    ...prev.additional,
                                    passportPhoto: {
                                      ...prev.additional.passportPhoto,
                                      matteEnabled: e.target.checked,
                                    },
                                  },
                                }
                              : prev
                          )
                        }
                        className="w-4 h-4 accent-[#2A5BE9]"
                      />
                      <span className="text-[13px] font-bold text-[#111827]">Matte Finish</span>
                    </label>
                  </div>
                </div>

                {services.additional.passportPhoto.packages.map((pkg, idx) => (
                  <div
                    key={`${idx}-${pkg.count}`}
                    className="grid grid-cols-1 sm:grid-cols-12 gap-3 p-3 rounded-xl bg-slate-50 border border-[#E5EAF5] items-end"
                  >
                    <label className="sm:col-span-5 block">
                      <span className="block text-[11px] font-bold text-slate-500 mb-1">
                        Package Label
                      </span>
                      <input
                        type="text"
                        value={pkg.label}
                        disabled={!isOwner}
                        onChange={(e) => {
                          const val = e.target.value;
                          setServices((prev) => {
                            if (!prev) return prev;
                            const nextPkgs = [...prev.additional.passportPhoto.packages];
                            nextPkgs[idx] = { ...nextPkgs[idx], label: val };
                            return {
                              ...prev,
                              additional: {
                                ...prev.additional,
                                passportPhoto: {
                                  ...prev.additional.passportPhoto,
                                  packages: nextPkgs,
                                },
                              },
                            };
                          });
                        }}
                        className="w-full min-h-[44px] px-3 rounded-xl border border-[#E5EAF5] bg-white text-[13px] font-bold"
                      />
                    </label>
                    <label className="sm:col-span-3 block">
                      <span className="block text-[11px] font-bold text-slate-500 mb-1">
                        Photos Count
                      </span>
                      <input
                        type="number"
                        min={1}
                        max={200}
                        value={pkg.count}
                        disabled={!isOwner}
                        onChange={(e) => {
                          const num = Math.max(1, Number(e.target.value) || 1);
                          setServices((prev) => {
                            if (!prev) return prev;
                            const nextPkgs = [...prev.additional.passportPhoto.packages];
                            nextPkgs[idx] = { ...nextPkgs[idx], count: num };
                            return {
                              ...prev,
                              additional: {
                                ...prev.additional,
                                passportPhoto: {
                                  ...prev.additional.passportPhoto,
                                  packages: nextPkgs,
                                },
                              },
                            };
                          });
                        }}
                        className="w-full min-h-[44px] px-3 rounded-xl border border-[#E5EAF5] bg-white text-[13px] font-bold"
                      />
                    </label>
                    <div className="sm:col-span-3">
                      <CurrencyInput
                        label="Package Price"
                        value={pkg.price}
                        onChange={(v) => {
                          setServices((prev) => {
                            if (!prev) return prev;
                            const nextPkgs = [...prev.additional.passportPhoto.packages];
                            nextPkgs[idx] = { ...nextPkgs[idx], price: v };
                            return {
                              ...prev,
                              additional: {
                                ...prev.additional,
                                passportPhoto: {
                                  ...prev.additional.passportPhoto,
                                  packages: nextPkgs,
                                },
                              },
                            };
                          });
                        }}
                      />
                    </div>
                    <div className="sm:col-span-1 flex justify-end">
                      {isOwner && services.additional.passportPhoto.packages.length > 1 && (
                        <button
                          type="button"
                          onClick={() =>
                            setServices((prev) =>
                              prev
                                ? {
                                    ...prev,
                                    additional: {
                                      ...prev.additional,
                                      passportPhoto: {
                                        ...prev.additional.passportPhoto,
                                        packages:
                                          prev.additional.passportPhoto.packages.filter(
                                            (_, i) => i !== idx
                                          ),
                                      },
                                    },
                                  }
                                : prev
                            )
                          }
                          className="min-h-[44px] min-w-[44px] rounded-xl bg-red-50 text-red-600 flex items-center justify-center hover:bg-red-100"
                          aria-label="Remove package"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
                {isOwner && (
                  <button
                    type="button"
                    onClick={() =>
                      setServices((prev) =>
                        prev
                          ? {
                              ...prev,
                              additional: {
                                ...prev.additional,
                                passportPhoto: {
                                  ...prev.additional.passportPhoto,
                                  packages: [
                                    ...prev.additional.passportPhoto.packages,
                                    { label: "24 Photos", count: 24, price: "110.00" },
                                  ],
                                },
                              },
                            }
                          : prev
                      )
                    }
                    className="min-h-[40px] px-3.5 py-2 rounded-xl bg-[#E9F0FF] text-[#2A5BE9] font-bold text-[13px] inline-flex items-center gap-1.5"
                  >
                    <Plus className="w-4 h-4" />
                    Add Photo Package
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Transparent Cover */}
          <div className="space-y-3 pt-2 border-t border-[#E5EAF5]">
            <ToggleSwitch
              label="Transparent Cover"
              description="Clear plastic front cover sheet"
              checked={services.additional.transparentCover.enabled}
              disabled={!isOwner}
              onChange={(v) =>
                setServices((prev) =>
                  prev
                    ? {
                        ...prev,
                        additional: {
                          ...prev.additional,
                          transparentCover: { ...prev.additional.transparentCover, enabled: v },
                        },
                      }
                    : prev
                )
              }
            />
            {services.additional.transparentCover.enabled && (
              <div className="ml-2 pl-4 border-l-2 border-[#2A5BE9]/30 max-w-xs">
                <CurrencyInput
                  label="Price per cover"
                  value={services.additional.transparentCover.price}
                  onChange={(v) =>
                    setServices((prev) =>
                      prev
                        ? {
                            ...prev,
                            additional: {
                              ...prev.additional,
                              transparentCover: { ...prev.additional.transparentCover, price: v },
                            },
                          }
                        : prev
                    )
                  }
                />
              </div>
            )}
          </div>

          {/* Page Numbering */}
          <div className="space-y-3 pt-2 border-t border-[#E5EAF5]">
            <ToggleSwitch
              label="Page Numbering"
              description="Print page numbers automatically across the document"
              checked={services.additional.pageNumbering.enabled}
              disabled={!isOwner}
              onChange={(v) =>
                setServices((prev) =>
                  prev
                    ? {
                        ...prev,
                        additional: {
                          ...prev.additional,
                          pageNumbering: { ...prev.additional.pageNumbering, enabled: v },
                        },
                      }
                    : prev
                )
              }
            />
            {services.additional.pageNumbering.enabled && (
              <div className="ml-2 pl-4 border-l-2 border-[#2A5BE9]/30 grid grid-cols-1 sm:grid-cols-2 gap-4 items-end">
                <div>
                  <span className="block text-[12px] font-bold text-slate-600 mb-1.5">
                    Pricing Mode
                  </span>
                  <div className="grid grid-cols-2 gap-2">
                    {[
                      { id: "per_document" as const, label: "Per Document" },
                      { id: "per_page" as const, label: "Per Page" },
                    ].map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        disabled={!isOwner}
                        onClick={() =>
                          setServices((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  additional: {
                                    ...prev.additional,
                                    pageNumbering: {
                                      ...prev.additional.pageNumbering,
                                      pricingMode: opt.id,
                                    },
                                  },
                                }
                              : prev
                          )
                        }
                        className={`min-h-[44px] px-3 rounded-xl border text-[13px] font-bold transition-colors ${
                          services.additional.pageNumbering.pricingMode === opt.id
                            ? "bg-[#2A5BE9] border-[#2A5BE9] text-white"
                            : "bg-white border-[#E5EAF5] text-slate-700"
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
                <CurrencyInput
                  label={
                    services.additional.pageNumbering.pricingMode === "per_page"
                      ? "Price per page (₹)"
                      : "Flat price per document (₹)"
                  }
                  value={services.additional.pageNumbering.price}
                  onChange={(v) =>
                    setServices((prev) =>
                      prev
                        ? {
                            ...prev,
                            additional: {
                              ...prev.additional,
                              pageNumbering: { ...prev.additional.pageNumbering, price: v },
                            },
                          }
                        : prev
                    )
                  }
                />
              </div>
            )}
          </div>
        </SectionCard>

        {/* D. EXTRAS */}
        <SectionCard
          icon={<Sparkles className="w-5 h-5" />}
          title="D. Extras"
          subtitle="Configure optional print enhancements."
        >
          {/* High Quality Extra Charge */}
          <div className="space-y-3">
            <ToggleSwitch
              label="High Quality Surcharge"
              description="Optional extra charge applied when High Quality printing is selected"
              checked={services.extras.highQuality.enabled}
              disabled={!isOwner}
              onChange={(v) =>
                setServices((prev) =>
                  prev
                    ? {
                        ...prev,
                        extras: {
                          ...prev.extras,
                          highQuality: { ...prev.extras.highQuality, enabled: v },
                        },
                      }
                    : prev
                )
              }
            />
            {services.extras.highQuality.enabled && (
              <div className="ml-2 pl-4 border-l-2 border-[#2A5BE9]/30 max-w-xs">
                <CurrencyInput
                  label="High Quality Surcharge per order (₹)"
                  value={services.extras.highQuality.price}
                  onChange={(v) =>
                    setServices((prev) =>
                      prev
                        ? {
                            ...prev,
                            extras: {
                              ...prev.extras,
                              highQuality: { ...prev.extras.highQuality, price: v },
                            },
                          }
                        : prev
                    )
                  }
                />
              </div>
            )}
          </div>
        </SectionCard>
      </div>

      {/* Floating Save Bar */}
      {isOwner && isDirty && (
        <div className="fixed bottom-4 left-4 right-4 md:left-72 z-40 max-w-3xl mx-auto bg-[#111827] text-white rounded-2xl px-4 py-3 shadow-xl flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-[13px] font-semibold">
            <CheckCircle2 className="w-4 h-4 text-[#6A8FEC] shrink-0" />
            <span>You have unsaved printing service changes.</span>
          </div>
          <button
            type="button"
            disabled={saving || Boolean(validationError)}
            onClick={handleSave}
            className="min-h-[42px] px-4 py-2 rounded-xl bg-[#2A5BE9] hover:bg-[#4B74E5] disabled:opacity-50 text-white font-bold text-[13px] flex items-center gap-1.5 shrink-0"
          >
            <Check className="w-4 h-4" />
            {saving ? "Saving..." : "Save"}
          </button>
        </div>
      )}
    </div>
  );
}
