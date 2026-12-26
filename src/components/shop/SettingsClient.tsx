"use client";

import React, { useState, useRef, useEffect, useCallback } from "react";
import { AlertCircle, Bell, LogOut, MapPin, RefreshCw } from "lucide-react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { toast } from "sonner";
import NotificationPreferencesPanel from "@/components/business/NotificationPreferencesPanel";
import {
  fetchWithTimeout,
  getNetworkErrorMessage,
  isAbortError,
  promiseWithTimeout,
  RequestTimeoutError,
} from "@/lib/net/fetch-with-timeout";

export default function SettingsClient({ shopId, isOwner = true }: { shopId: string; isOwner?: boolean }) {
  const router = useRouter();
  const supabase = createClient();

  const [formData, setFormData] = useState({
    name: "",
    description: "",
    address: "",
    latitude: 0,
    longitude: 0,
    businessHours: "",
    contactEmail: "",
    contactPhone: "",
  });
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [isLocating, setIsLocating] = useState(false);
  const [profileImg, setProfileImg] = useState("");
  const [ownerName, setOwnerName] = useState("Shop Owner");
  const fileInputRef = useRef<HTMLInputElement>(null);
  const mountedRef = useRef(true);
  const abortControllerRef = useRef<AbortController | null>(null);
  const inFlightLoadRef = useRef(false);
  const hasLoadedRef = useRef(false);
  const savedSnapshotRef = useRef("");
  const formDataRef = useRef(formData);
  formDataRef.current = formData;

  const isDirtyRef = useRef(false);
  isDirtyRef.current = hasLoadedRef.current && savedSnapshotRef.current !== JSON.stringify(formData);

  const handleImageUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      const url = URL.createObjectURL(file);
      setProfileImg(url);
    }
  };

  const loadShop = useCallback(async ({ preserveUnsaved = false }: { preserveUnsaved?: boolean } = {}) => {
    if (inFlightLoadRef.current) return null;
    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;
    inFlightLoadRef.current = true;

    if (!hasLoadedRef.current && mountedRef.current) {
      setLoading(true);
      setLoadError(null);
    }

    try {
      const res = await fetchWithTimeout(`/api/shops/${shopId}`, {
        cache: "no-store",
        signal: controller.signal,
        timeoutMs: 10_000,
        timeoutMessage: "Shop settings took too long to load. Please retry.",
      });
      const data = await res.json().catch(() => ({}));
      if (!mountedRef.current || controller.signal.aborted) return null;

      if (!res.ok) {
        throw new Error(data.error || "Failed to load shop settings.");
      }

      const nextForm = {
        name: data.name || "",
        description: data.description || "",
        address: data.address || "",
        latitude: data.latitude || 0,
        longitude: data.longitude || 0,
        contactEmail: data.contact_email || "",
        contactPhone: data.contact_phone || "",
        businessHours:
          typeof data.business_hours === "string"
            ? data.business_hours
            : JSON.stringify(data.business_hours || {}),
      };

      const nextSnapshot = JSON.stringify(nextForm);
      savedSnapshotRef.current = nextSnapshot;
      hasLoadedRef.current = true;
      setLoadError(null);

      if (!preserveUnsaved || !isDirtyRef.current) {
        setFormData(nextForm);
      }
      if (data.logo_url) setProfileImg(data.logo_url);
      return nextForm;
    } catch (err) {
      if (isAbortError(err) || !mountedRef.current) return null;
      const msg = getNetworkErrorMessage(err, "Failed to load shop settings.");
      if (!hasLoadedRef.current) {
        setLoadError(msg);
      }
      toast.error(msg);
      return null;
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
      inFlightLoadRef.current = false;
      if (mountedRef.current) {
        setLoading(false);
      }
    }
  }, [shopId]);

  useEffect(() => {
    mountedRef.current = true;
    loadShop();

    const handleResumeRecovery = () => {
      if (!mountedRef.current || inFlightLoadRef.current) return;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      if (!hasLoadedRef.current) {
        loadShop({ preserveUnsaved: true });
      }
    };

    document.addEventListener("visibilitychange", handleResumeRecovery);
    window.addEventListener("pageshow", handleResumeRecovery);

    return () => {
      mountedRef.current = false;
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
      inFlightLoadRef.current = false;
      document.removeEventListener("visibilitychange", handleResumeRecovery);
      window.removeEventListener("pageshow", handleResumeRecovery);
    };
  }, [loadShop]);

  const handleGetLocation = () => {
    if (!navigator.geolocation) {
      toast.error("Geolocation is not supported by your browser.");
      return;
    }

    setIsLocating(true);
    navigator.geolocation.getCurrentPosition(
      async (position) => {
        const { latitude, longitude } = position.coords;
        try {
          // Use OpenStreetMap Nominatim API for free reverse geocoding
          const res = await fetchWithTimeout(
            `https://nominatim.openstreetmap.org/reverse?format=json&lat=${latitude}&lon=${longitude}`,
            { timeoutMs: 8_000, timeoutMessage: "Address lookup timed out." }
          );
          if (!res.ok) throw new Error("Failed to fetch address");
          const data = await res.json();
          const addressText = data.display_name;
          
          if (mountedRef.current) {
            setFormData(p => ({ ...p, address: addressText, latitude, longitude }));
            toast.success("Location updated! Please verify the address.");
          }
        } catch (err) {
          if (mountedRef.current) {
            toast.error(getNetworkErrorMessage(err, "Could not fetch address from coordinates."));
          }
        } finally {
          if (mountedRef.current) {
            setIsLocating(false);
          }
        }
      },
      () => {
        if (mountedRef.current) {
          setIsLocating(false);
          toast.error("Failed to get your location. Please check browser permissions.");
        }
      },
      { enableHighAccuracy: true, timeout: 10_000 }
    );
  };

  const DAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];

  const getBusinessHoursObj = (): Record<string, { open: string; close: string }> => {
    if (!formData.businessHours || formData.businessHours.trim() === "") return {};
    try {
      return JSON.parse(formData.businessHours);
    } catch {
      return {};
    }
  };

  const handleHourChange = (day: string, field: "open" | "close", value: string) => {
    const obj = getBusinessHoursObj();
    if (!obj[day]) obj[day] = { open: "09:00", close: "18:00" };
    obj[day][field] = value;
    setFormData(p => ({ ...p, businessHours: JSON.stringify(obj) }));
  };

  const toggleDay = (day: string) => {
    const obj = getBusinessHoursObj();
    if (obj[day]) {
      delete obj[day];
    } else {
      obj[day] = { open: "09:00", close: "18:00" };
    }
    setFormData(p => ({ ...p, businessHours: JSON.stringify(obj) }));
  };

  const handleSave = async () => {
    if (saving || loading) return;
    setSaving(true);
    try {
      let parsedHours = {};
      if (formData.businessHours.trim() !== "") {
        try {
          parsedHours = JSON.parse(formData.businessHours);
        } catch {
          throw new Error("Business Hours must be valid JSON format (e.g. {\"monday\": {\"open\": \"09:00\", \"close\": \"18:00\"}})");
        }
      }

      const payload = {
        name: formData.name,
        description: formData.description,
        address: formData.address,
        latitude: formData.latitude,
        longitude: formData.longitude,
        contactEmail: formData.contactEmail,
        contactPhone: formData.contactPhone,
        businessHours: parsedHours,
      };

      const res = await fetchWithTimeout(`/api/shops/${shopId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        timeoutMs: 10_000,
        timeoutMessage: "Save timed out. Checking server state while keeping your edits...",
      });
      
      if (!res.ok) {
        const errData = await res.json().catch(() => null);
        if (errData?.details) {
          throw new Error(JSON.stringify(errData.details));
        }
        throw new Error(errData?.error || `Failed to save settings (HTTP ${res.status}: ${res.statusText})`);
      }

      savedSnapshotRef.current = JSON.stringify(formDataRef.current);
      toast.success("Shop settings saved successfully!");
    } catch (err: unknown) {
      if (err instanceof RequestTimeoutError) {
        // Reload authoritative server state without discarding unsaved local edits
        const authoritative = await loadShop({ preserveUnsaved: true });
        if (
          authoritative &&
          authoritative.name === formDataRef.current.name &&
          authoritative.address === formDataRef.current.address &&
          authoritative.contactPhone === formDataRef.current.contactPhone
        ) {
          toast.success("Shop settings confirmed saved on server.");
          return;
        }
      }
      if (mountedRef.current) {
        toast.error(getNetworkErrorMessage(err, "Failed to save settings"));
      }
    } finally {
      if (mountedRef.current) {
        setSaving(false);
      }
    }
  };

  const handleLogout = async () => {
    try {
      await Promise.all([
        promiseWithTimeout(supabase.auth.signOut(), 6_000, "Logout timed out."),
        fetchWithTimeout("/api/auth/staff-logout", {
          method: "POST",
          timeoutMs: 5_000,
        }).catch(() => {}),
      ]);
      toast.success("Logged out successfully");
      router.push("/");
      router.refresh();
    } catch (err) {
      toast.error(getNetworkErrorMessage(err, "Failed to log out"));
    }
  };

  if (loading) {
    return (
      <div className="flex-1 flex flex-col h-full bg-[#F8FAFC] p-4 md:p-8 animate-pulse">
        <div className="max-w-4xl mx-auto w-full space-y-6">
          <div className="h-20 bg-white rounded-[16px] border border-[#E5EAF5]" />
          <div className="h-24 bg-white rounded-[16px] border border-[#E5EAF5]" />
          <div className="h-72 bg-white rounded-[16px] border border-[#E5EAF5]" />
        </div>
      </div>
    );
  }

  if (loadError && !hasLoadedRef.current) {
    return (
      <div className="flex-1 flex items-center justify-center p-6 bg-[#F8FAFC]">
        <div className="bg-white border border-red-200 rounded-2xl p-6 max-w-md w-full text-center space-y-4 shadow-sm">
          <AlertCircle className="w-8 h-8 text-red-500 mx-auto" />
          <p className="text-sm font-semibold text-red-700">{loadError}</p>
          <button
            type="button"
            onClick={() => loadShop()}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#2A5BE9] hover:bg-[#1E4AD1] text-white font-bold text-sm"
          >
            <RefreshCw className="w-4 h-4" />
            Retry
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 flex flex-col h-full bg-[#F8FAFC] overflow-y-auto custom-scrollbar">
      
      {/* Top Header */}
      <header className="h-16 md:h-20 flex items-center justify-between px-4 md:px-8 border-b border-[#E5EAF5] bg-white shrink-0 sticky top-0 z-10">
        <div>
          <h1 className="text-xl md:text-[24px] font-bold text-[#111827] tracking-tight">Settings</h1>
          <p className="hidden md:block text-[14px] text-[#6B7280] font-medium mt-0.5">Manage your shop details</p>
        </div>
        
        <div className="flex items-center gap-4 md:gap-6">
          <button className="relative w-10 h-10 rounded-full hover:bg-slate-100 flex items-center justify-center transition-colors">
            <Bell className="w-5 h-5 text-[#6B7280]" />
            <div className="absolute top-2 right-2 w-2 h-2 bg-red-500 rounded-full border-2 border-white" />
          </button>
          <div className="flex items-center gap-3">
            {profileImg ? (
              <img src={profileImg} alt="Profile" className="w-10 h-10 rounded-full object-cover shadow-sm border border-slate-100" />
            ) : (
              <div className="w-10 h-10 rounded-full bg-[#FFB5A7] text-[#FF6B57] font-bold flex items-center justify-center text-sm shadow-sm border border-slate-100">
                {isOwner ? "OW" : "ST"}
              </div>
            )}
            <div className="hidden md:flex flex-col">
              <span className="text-[14px] font-bold text-[#111827]">{ownerName}</span>
              <span className="text-[12px] font-medium text-[#6B7280]">{isOwner ? "Owner" : "Staff"}</span>
            </div>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="p-4 md:p-8 max-w-4xl mx-auto w-full">
        
        {/* Printing Services Link Card */}
        <div className="bg-white border border-[#E5EAF5] rounded-[16px] shadow-sm overflow-hidden mb-6 md:mb-8 p-4 md:p-6 flex flex-col md:flex-row gap-4 items-start md:items-center justify-between">
          <div>
            <h2 className="text-[18px] font-bold text-[#111827]">Printing Services</h2>
            <p className="text-[14px] text-[#6B7280] mt-1">
              Enable supported print modes, binding options, additional services, and custom prices.
            </p>
          </div>
          <button
            type="button"
            onClick={() => router.push("/shop/settings/services")}
            className="w-full md:w-auto min-h-[44px] px-6 py-2.5 bg-[#2A5BE9] hover:bg-[#1E4AD1] text-white font-bold text-[14px] rounded-[12px] transition-colors shadow-xs"
          >
            Configure Services
          </button>
        </div>

        {/* Pricing Link Card */}
        <div className="bg-white border border-[#E5EAF5] rounded-[16px] shadow-sm overflow-hidden mb-6 md:mb-8 p-4 md:p-6 flex flex-col md:flex-row gap-4 items-start md:items-center justify-between">
          <div>
            <h2 className="text-[18px] font-bold text-[#111827]">Pricing &amp; Matrix</h2>
            <p className="text-[14px] text-[#6B7280] mt-1">Configure pricing for print, xerox, binding, and other services.</p>
          </div>
          <button 
            type="button"
            onClick={() => router.push("/shop/pricing")}
            className="w-full md:w-auto min-h-[44px] px-6 py-2.5 bg-white border border-[#E5EAF5] text-[#111827] font-bold text-[14px] rounded-[12px] hover:bg-slate-50 transition-colors shadow-xs"
          >
            Customize Prices
          </button>
        </div>

        {/* Payment Setup Link Card (Owner only) */}
        {isOwner ? (
          <div className="bg-white border border-[#E5EAF5] rounded-[16px] shadow-sm overflow-hidden mb-6 md:mb-8 p-4 md:p-6 flex flex-col md:flex-row gap-4 items-start md:items-center justify-between">
            <div>
              <h2 className="text-[18px] font-bold text-[#111827]">Payment Setup</h2>
              <p className="text-[14px] text-[#6B7280] mt-1">Connect your Razorpay account to receive payments.</p>
            </div>
            <button 
              type="button"
              onClick={() => router.push("/shop/settings/payment")}
              className="w-full md:w-auto min-h-[44px] px-6 py-2.5 bg-white border border-[#E5EAF5] text-[#111827] font-bold text-[14px] rounded-[12px] hover:bg-slate-50 transition-colors shadow-xs"
            >
              Configure Payments
            </button>
          </div>
        ) : (
          <div className="bg-amber-50 border border-amber-200 rounded-[16px] p-4 mb-6 md:mb-8 text-sm font-medium text-amber-800">
            Viewing shop settings in read-only mode. Only the shop owner can edit shop details or payment settings.
          </div>
        )}

        {/* Single Settings Card */}
        <div className="bg-white border border-[#E5EAF5] rounded-[16px] shadow-sm overflow-hidden">
          
          <div className="px-4 md:px-8 py-6 border-b border-[#E5EAF5]">
            <h2 className="text-[20px] font-bold text-[#111827]">Shop Information</h2>
            <p className="text-[14px] text-[#6B7280] mt-1">Update your shop details.</p>
          </div>

          <div className="p-4 md:p-8 space-y-6">
            
            {/* Profile Image Upload */}
            <div className="flex flex-col sm:flex-row items-center sm:items-start gap-4 sm:gap-6 pb-6 border-b border-slate-100 text-center sm:text-left">
              <div className="relative">
                {profileImg ? (
                  <img src={profileImg} alt="Shop Profile" className="w-20 h-20 rounded-full object-cover border border-slate-200 shadow-sm" />
                ) : (
                  <div className="w-20 h-20 rounded-full bg-slate-100 border border-slate-200 flex items-center justify-center text-slate-400 text-[12px] font-medium shadow-sm">
                    No Image
                  </div>
                )}
              </div>
              <div>
                <h3 className="text-[14px] font-bold text-[#111827] mb-1">Shop Profile Image</h3>
                <p className="text-[13px] text-[#6B7280] mb-3">This will be displayed to students when they select your shop.</p>
                <div className="flex flex-col sm:flex-row gap-3">
                  <input 
                    type="file" 
                    accept="image/*" 
                    className="hidden" 
                    ref={fileInputRef} 
                    onChange={handleImageUpload} 
                  />
                  <button 
                    onClick={() => fileInputRef.current?.click()}
                    className="w-full sm:w-auto px-4 py-2 bg-white border border-[#E5EAF5] text-[#111827] font-medium text-[13px] rounded-lg hover:bg-slate-50 transition-colors shadow-sm"
                  >
                    Upload new image
                  </button>
                  <button 
                    onClick={() => setProfileImg("")}
                    className="w-full sm:w-auto px-4 py-2 text-red-600 font-medium text-[13px] hover:bg-red-50 rounded-lg transition-colors"
                  >
                    Remove
                  </button>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-6 pb-6 border-b border-slate-100">
              <div>
                <label className="block text-sm font-bold text-slate-900 mb-2">Shop Name</label>
                <input 
                  type="text" 
                  value={formData.name}
                  onChange={e => setFormData(p => ({ ...p, name: e.target.value }))}
                  className="w-full px-4 py-3 bg-white border border-slate-200 rounded-[12px] text-sm focus:outline-none focus:ring-2 focus:ring-[#2A5BE9] focus:border-transparent transition-shadow" 
                />
              </div>
              <div>
                <div className="flex items-center justify-between mb-2">
                  <label className="block text-sm font-bold text-slate-900">Shop Address</label>
                  <button 
                    onClick={handleGetLocation} 
                    disabled={isLocating}
                    className="text-sm font-bold text-[#2A5BE9] hover:text-[#1f4cd9] flex items-center gap-1 disabled:opacity-50"
                  >
                    <MapPin className="w-3.5 h-3.5" />
                    {isLocating ? "Locating..." : "Set up my location"}
                  </button>
                </div>
                <input 
                  type="text" 
                  value={formData.address}
                  onChange={e => setFormData(p => ({ ...p, address: e.target.value }))}
                  className="w-full px-4 py-3 bg-white border border-slate-200 rounded-[12px] text-sm focus:outline-none focus:ring-2 focus:ring-[#2A5BE9] focus:border-transparent transition-shadow" 
                />
              </div>
              <div>
                <label className="block text-sm font-bold text-slate-900 mb-2">Contact Email</label>
                <input 
                  type="email" 
                  value={formData.contactEmail}
                  onChange={e => setFormData(p => ({ ...p, contactEmail: e.target.value }))}
                  className="w-full px-4 py-3 bg-white border border-slate-200 rounded-[12px] text-sm focus:outline-none focus:ring-2 focus:ring-[#2A5BE9] focus:border-transparent transition-shadow" 
                />
              </div>
              <div>
                <label className="block text-sm font-bold text-slate-900 mb-2">Contact Phone</label>
                <input 
                  type="tel" 
                  value={formData.contactPhone}
                  onChange={e => setFormData(p => ({ ...p, contactPhone: e.target.value }))}
                  className="w-full px-4 py-3 bg-white border border-slate-200 rounded-[12px] text-sm focus:outline-none focus:ring-2 focus:ring-[#2A5BE9] focus:border-transparent transition-shadow" 
                />
              </div>
            </div>

            <div className="pb-6 border-b border-slate-100">
              <label className="block text-sm font-bold text-slate-900 mb-2">Shop Description</label>
              <textarea 
                rows={3}
                value={formData.description}
                onChange={e => setFormData(p => ({ ...p, description: e.target.value }))}
                className="w-full px-4 py-3 bg-white border border-slate-200 rounded-[12px] text-sm focus:outline-none focus:ring-2 focus:ring-[#2A5BE9] focus:border-transparent transition-shadow resize-none" 
              />
            </div>

            <div className="pb-6 border-b border-slate-100">
              <label className="block text-sm font-bold text-slate-900 mb-4">Business Hours</label>
              <div className="space-y-3">
                {DAYS.map(day => {
                  const hoursObj = getBusinessHoursObj();
                  const isOpen = !!hoursObj[day];
                  const openTime = isOpen ? hoursObj[day].open : "09:00";
                  const closeTime = isOpen ? hoursObj[day].close : "18:00";

                  return (
                    <div key={day} className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4 p-3 bg-slate-50 border border-slate-200 rounded-xl min-w-0">
                      <div className="flex items-center gap-3 sm:w-32 shrink-0">
                        <input 
                          type="checkbox" 
                          checked={isOpen}
                          onChange={() => toggleDay(day)}
                          className="w-4 h-4 text-[#2A5BE9] rounded border-slate-300 focus:ring-[#2A5BE9]"
                        />
                        <span className="text-sm font-bold text-slate-900 capitalize">{day}</span>
                      </div>
                      
                      {isOpen ? (
                        <div className="flex items-center gap-2 flex-1 flex-wrap min-w-0">
                          <input 
                            type="time" 
                            value={openTime}
                            onChange={(e) => handleHourChange(day, "open", e.target.value)}
                            className="px-3 py-1.5 bg-white border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-[#2A5BE9] focus:border-transparent"
                          />
                          <span className="text-slate-400 text-sm font-medium">to</span>
                          <input 
                            type="time" 
                            value={closeTime}
                            onChange={(e) => handleHourChange(day, "close", e.target.value)}
                            className="px-3 py-1.5 bg-white border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-[#2A5BE9] focus:border-transparent"
                          />
                        </div>
                      ) : (
                        <div className="flex-1 text-sm font-medium text-slate-400">Closed</div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Submit Button */}
            {isOwner && (
              <div className="pt-4">
                <button 
                  type="button"
                  onClick={handleSave}
                  disabled={loading || saving}
                  className="w-full sm:w-auto bg-[#2A5BE9] hover:bg-[#1f4cd9] disabled:opacity-50 text-white font-bold h-12 px-8 rounded-[12px] shadow-sm transition-colors text-[15px]"
                >
                  {saving ? "Saving..." : "Save Changes"}
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Mobile Quick Controls (< 768px): essential links without Staff/Reports clutter */}
        <div className="md:hidden grid grid-cols-2 gap-2.5 mt-6">
          <a
            href="/shop/settings/services"
            className="min-h-[48px] px-3.5 py-3 rounded-2xl bg-white border border-[#E5EAF5] text-xs font-bold text-slate-900 flex items-center justify-center text-center shadow-xs hover:border-[#2A5BE9]"
          >
            Printing Services
          </a>
          <a
            href="/shop/pricing"
            className="min-h-[48px] px-3.5 py-3 rounded-2xl bg-white border border-[#E5EAF5] text-xs font-bold text-slate-900 flex items-center justify-center text-center shadow-xs hover:border-[#2A5BE9]"
          >
            Pricing &amp; Matrix
          </a>
          {isOwner && (
            <a
              href="/shop/settings/payment"
              className="min-h-[48px] px-3.5 py-3 rounded-2xl bg-white border border-[#E5EAF5] text-xs font-bold text-slate-900 flex items-center justify-center text-center shadow-xs hover:border-[#2A5BE9]"
            >
              Payment Setup
            </a>
          )}
          <a
            href="#notifications-section"
            className="min-h-[48px] px-3.5 py-3 rounded-2xl bg-white border border-[#E5EAF5] text-xs font-bold text-slate-900 flex items-center justify-center text-center shadow-xs hover:border-[#2A5BE9]"
          >
            Notifications
          </a>
        </div>

        {/* Notification & Push Alert Preferences */}
        <div id="notifications-section" className="bg-white border border-[#E5EAF5] rounded-[16px] shadow-sm overflow-hidden mt-6 md:mt-8">
          <div className="px-4 md:px-8 py-6 border-b border-[#E5EAF5]">
            <h2 className="text-[20px] font-bold text-[#111827] flex items-center gap-2">
              <Bell className="w-5 h-5 text-[#2A5BE9]" />
              Notification Preferences
            </h2>
            <p className="text-[14px] text-[#6B7280] mt-1">
              Manage browser notifications, background multi-device Web Push, order alerts, and sound.
            </p>
          </div>
          <div className="p-4 md:p-8">
            <NotificationPreferencesPanel />
          </div>
        </div>

        {/* Legal & Policies */}
        <div className="bg-white border border-[#E5EAF5] rounded-[16px] shadow-sm overflow-hidden mt-6 md:mt-8">
          <div className="px-4 md:px-8 py-5 border-b border-[#E5EAF5]">
            <h2 className="text-[18px] font-bold text-slate-900">Legal &amp; Platform Policies</h2>
          </div>
          <div className="p-4 md:p-8 flex flex-wrap gap-4 text-sm font-semibold">
            <a href="/terms" className="text-blue-600 hover:underline">
              Terms &amp; Conditions
            </a>
            <a href="/privacy" className="text-blue-600 hover:underline">
              Privacy Policy
            </a>
            <a href="/policies" className="text-blue-600 hover:underline">
              Platform, Refund &amp; Retention Policies
            </a>
          </div>
        </div>

        {/* Danger Zone */}
        <div className="bg-white border border-[#E5EAF5] rounded-[16px] shadow-sm overflow-hidden mt-6 md:mt-8">
          <div className="px-4 md:px-8 py-6 border-b border-[#E5EAF5]">
            <h2 className="text-[20px] font-bold text-red-600">Danger Zone</h2>
            <p className="text-[14px] text-[#6B7280] mt-1">Actions that affect your account session.</p>
          </div>
          <div className="p-4 md:p-8">
            <button 
              onClick={handleLogout}
              className="w-full sm:w-auto bg-[#FEF2F2] border border-[#FECACA] text-[#DC2626] font-bold px-8 h-12 rounded-[12px] flex items-center justify-center gap-2 hover:bg-[#FEE2E2] transition-colors shadow-sm"
            >
              <LogOut className="w-5 h-5" />
              Log Out
            </button>
          </div>
        </div>

      </main>
    </div>
  );
}
