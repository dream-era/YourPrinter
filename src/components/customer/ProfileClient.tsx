"use client";

import React, { useEffect, useRef, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { createClient } from "@/lib/supabase/client";
import {
  Bell,
  Camera,
  ChevronRight,
  HelpCircle,
  KeyRound,
  LogOut,
  ReceiptText,
  Settings,
  Trash2,
  Upload,
  X,
  ZoomIn,
} from "lucide-react";
import { getPasswordResetRedirectUrl } from "@/lib/config/app-url";
import {
  normalizeProfile,
  type NormalizedProfile,
  type RawProfileRecord,
} from "@/lib/profile/normalize";
import {
  MAX_AVATAR_SIZE_BYTES,
  normalizeAvatarMimeType,
  type AvatarMimeType,
} from "@/lib/storage/avatar";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

export default function ProfileClient({
  initialUser,
}: {
  initialUser: RawProfileRecord | NormalizedProfile | null;
}) {
  const router = useRouter();
  const supabase = createClient();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [user, setUser] = useState<NormalizedProfile>(normalizeProfile(initialUser));
  const [loading, setLoading] = useState(!initialUser);
  const [savingProfile, setSavingProfile] = useState(false);
  const [showLogoutModal, setShowLogoutModal] = useState(false);
  const [showSettingsModal, setShowSettingsModal] = useState(false);
  const [loadingPrefs, setLoadingPrefs] = useState(false);
  const [savingPrefKey, setSavingPrefKey] = useState<string | null>(null);
  const [sendingResetEmail, setSendingResetEmail] = useState(false);
  const [notifPrefs, setNotifPrefs] = useState({
    browserEnabled: true,
    notifyOrderStatus: true,
    soundEnabled: true,
  });

  // Avatar crop/preview modal state
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [previewSrc, setPreviewSrc] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [offsetX, setOffsetX] = useState(0);
  const [offsetY, setOffsetY] = useState(0);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [removingPhoto, setRemovingPhoto] = useState(false);

  useEffect(() => {
    if (initialUser) return;
    const fetchUser = async () => {
      try {
        const {
          data: { user: authUser },
        } = await supabase.auth.getUser();
        if (authUser) {
          const { data: profile } = await supabase
            .from("profiles")
            .select("*")
            .eq("id", authUser.id)
            .maybeSingle();

          setUser(normalizeProfile(profile, authUser));
        } else {
          router.push("/auth/login");
        }
      } catch (error) {
        console.error("Error fetching user:", error);
      } finally {
        setLoading(false);
      }
    };

    fetchUser();
  }, [supabase, initialUser, router]);

  useEffect(() => {
    return () => {
      if (previewSrc) URL.revokeObjectURL(previewSrc);
    };
  }, [previewSrc]);

  // Prevent background scrolling when any modal is open on mobile/desktop
  useEffect(() => {
    const isModalOpen = showLogoutModal || showSettingsModal || Boolean(previewSrc);
    if (!isModalOpen) return;
    const prevBodyOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prevBodyOverflow;
    };
  }, [showLogoutModal, showSettingsModal, previewSrc]);

  useEffect(() => {
    if (!showSettingsModal) return;
    let active = true;
    const loadPrefs = async () => {
      setLoadingPrefs(true);
      try {
        const res = await fetch("/api/notifications/preferences");
        if (!res.ok) return;
        const json = await res.json();
        if (active && json?.preferences) {
          setNotifPrefs({
            browserEnabled: Boolean(json.preferences.browserEnabled ?? true),
            notifyOrderStatus: Boolean(json.preferences.notifyOrderStatus ?? true),
            soundEnabled: Boolean(json.preferences.soundEnabled ?? true),
          });
        }
      } catch {
        // Keep current defaults cleanly
      } finally {
        if (active) setLoadingPrefs(false);
      }
    };
    loadPrefs();
    return () => {
      active = false;
    };
  }, [showSettingsModal]);

  const handleTogglePreference = async (
    key: "browserEnabled" | "notifyOrderStatus" | "soundEnabled"
  ) => {
    const nextValue = !notifPrefs[key];
    setNotifPrefs((prev) => ({ ...prev, [key]: nextValue }));
    setSavingPrefKey(key);
    try {
      const res = await fetch("/api/notifications/preferences", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ [key]: nextValue }),
      });
      if (!res.ok) {
        throw new Error("Could not update notification preference.");
      }
      toast.success("Notification preference saved");
    } catch (err: unknown) {
      setNotifPrefs((prev) => ({ ...prev, [key]: !nextValue }));
      toast.error(err instanceof Error ? err.message : "Failed to save preference");
    } finally {
      setSavingPrefKey(null);
    }
  };

  const handleSendPasswordReset = async () => {
    if (!user.email) {
      toast.error("No email address associated with this account.");
      return;
    }
    setSendingResetEmail(true);
    try {
      const { error } = await supabase.auth.resetPasswordForEmail(user.email, {
        redirectTo: getPasswordResetRedirectUrl(),
      });
      if (error) throw error;
      toast.success(`Password reset link sent to ${user.email}`);
    } catch (err: unknown) {
      toast.error(
        err instanceof Error ? err.message : "Failed to send password reset email"
      );
    } finally {
      setSendingResetEmail(false);
    }
  };

  const handleOpenPicker = () => {
    fileInputRef.current?.click();
  };

  const handleFileSelected = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;

    const mime = normalizeAvatarMimeType(file.type);
    if (!mime) {
      toast.error("Please select a JPG, JPEG, PNG, or WEBP image.");
      return;
    }

    if (file.size > MAX_AVATAR_SIZE_BYTES) {
      toast.error("Photo must be 5 MB or smaller.");
      return;
    }

    if (previewSrc) URL.revokeObjectURL(previewSrc);
    setSelectedFile(file);
    setPreviewSrc(URL.createObjectURL(file));
    setZoom(1);
    setOffsetX(0);
    setOffsetY(0);
  };

  const handleCancelCrop = () => {
    if (previewSrc) URL.revokeObjectURL(previewSrc);
    setSelectedFile(null);
    setPreviewSrc(null);
    setZoom(1);
    setOffsetX(0);
    setOffsetY(0);
  };

  const buildCroppedAvatarBlob = async (
    file: File,
    srcUrl: string,
    targetMime: AvatarMimeType
  ): Promise<{ blob: Blob; mime: AvatarMimeType }> => {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        try {
          const size = 512;
          const canvas = document.createElement("canvas");
          canvas.width = size;
          canvas.height = size;
          const ctx = canvas.getContext("2d");
          if (!ctx) {
            resolve({ blob: file, mime: targetMime });
            return;
          }

          const baseScale = Math.max(size / img.naturalWidth, size / img.naturalHeight);
          const effectiveScale = baseScale * zoom;
          const drawW = img.naturalWidth * effectiveScale;
          const drawH = img.naturalHeight * effectiveScale;

          const maxShiftX = Math.max(0, (drawW - size) / 2);
          const maxShiftY = Math.max(0, (drawH - size) / 2);
          const dx = (size - drawW) / 2 + (offsetX / 100) * maxShiftX;
          const dy = (size - drawH) / 2 + (offsetY / 100) * maxShiftY;

          ctx.fillStyle = "#ffffff";
          ctx.fillRect(0, 0, size, size);
          ctx.drawImage(img, dx, dy, drawW, drawH);

          canvas.toBlob(
            (outBlob) => {
              if (outBlob && outBlob.size <= MAX_AVATAR_SIZE_BYTES) {
                resolve({ blob: outBlob, mime: targetMime });
              } else {
                resolve({ blob: file, mime: targetMime });
              }
            },
            targetMime,
            0.9
          );
        } catch {
          resolve({ blob: file, mime: targetMime });
        }
      };
      img.onerror = () => resolve({ blob: file, mime: targetMime });
      img.src = srcUrl;
    });
  };

  const handleSaveAvatar = async () => {
    if (!selectedFile || !previewSrc) return;
    const targetMime = normalizeAvatarMimeType(selectedFile.type) || "image/jpeg";
    setUploadingPhoto(true);

    try {
      const { blob, mime } = await buildCroppedAvatarBlob(selectedFile, previewSrc, targetMime);

      if (blob.size > MAX_AVATAR_SIZE_BYTES) {
        throw new Error("Profile photo exceeds the 5 MB limit.");
      }

      // 1. Get pre-signed Backblaze B2 upload URL scoped to authenticated user
      const initRes = await fetch("/api/profile/avatar/upload-url", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mimeType: mime, sizeBytes: blob.size }),
      });
      const initJson = await initRes.json().catch(() => ({}));
      if (!initRes.ok || !initJson.uploadUrl) {
        throw new Error(initJson.error || "Could not initialize photo upload.");
      }

      // 2. PUT image directly to Backblaze B2
      const putRes = await fetch(initJson.uploadUrl, {
        method: "PUT",
        headers: {
          "Content-Type": mime,
        },
        body: blob,
      });
      if (!putRes.ok) {
        throw new Error("Cloud photo upload failed. Please retry.");
      }

      // 3. Server verifies size/magic bytes and persists profiles.avatar_url
      const completeRes = await fetch("/api/profile/avatar/complete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
      });
      const completeJson = await completeRes.json().catch(() => ({}));
      if (!completeRes.ok || !completeJson.avatarUrl) {
        throw new Error(completeJson.error || "Failed to confirm profile photo.");
      }

      setUser((prev) => ({
        ...prev,
        avatarUrl: completeJson.avatarUrl,
      }));
      handleCancelCrop();
      toast.success("Profile photo updated!");
      router.refresh();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Failed to upload profile photo");
    } finally {
      setUploadingPhoto(false);
    }
  };

  const handleRemoveAvatar = async () => {
    setRemovingPhoto(true);
    try {
      const res = await fetch("/api/profile/avatar", { method: "DELETE" });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(json.error || "Failed to remove photo");
      }
      setUser((prev) => ({
        ...prev,
        avatarUrl: "",
      }));
      toast.success("Profile photo removed");
      router.refresh();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Failed to remove photo");
    } finally {
      setRemovingPhoto(false);
    }
  };

  const handleLogout = async () => {
    try {
      await supabase.auth.signOut();
      toast.success("Logged out successfully");
      router.push("/");
      router.refresh();
    } catch {
      toast.error("Failed to log out");
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-[#F8FAFC] flex items-center justify-center">
        <div className="w-8 h-8 border-4 border-[#2563EB] border-t-transparent rounded-full animate-spin"></div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#F8FAFC] text-slate-900 pb-[100px] font-sans relative overflow-hidden">
      <input
        ref={fileInputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        onChange={handleFileSelected}
        className="hidden"
        aria-label="Choose profile photo"
      />

      {/* Background Gradient Blob */}
      <div className="absolute top-[-100px] left-1/2 -translate-x-1/2 w-[800px] h-[500px] bg-[radial-gradient(ellipse_at_center,_var(--tw-gradient-stops))] from-blue-100/50 via-white/10 to-transparent pointer-events-none z-0"></div>

      {/* Top App Bar */}
      <header className="relative z-10 sticky top-0 bg-transparent pt-6 pb-2">
        <div className="max-w-[700px] mx-auto px-5 flex items-center justify-between">
          <h1 className="text-[26px] font-black text-slate-900 tracking-tight">Profile</h1>
          <button
            type="button"
            aria-label="Account settings"
            onClick={() => setShowSettingsModal(true)}
            className="w-11 h-11 bg-white rounded-full flex items-center justify-center shadow-sm border border-slate-100 hover:bg-gray-50 transition-colors"
          >
            <Settings className="w-5 h-5 text-slate-700" />
          </button>
        </div>
      </header>

      <main className="max-w-[700px] mx-auto relative z-10 px-5 pt-4 flex flex-col gap-6">
        {/* User Avatar + Details */}
        <motion.div
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          className="flex flex-col items-center justify-center text-center pb-2"
        >
          <div className="relative mb-3">
            <button
              type="button"
              onClick={handleOpenPicker}
              aria-label="Change profile photo"
              className="group relative w-[108px] h-[108px] rounded-full p-1 bg-white shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB]"
            >
              {user.avatarUrl ? (
                <img
                  src={user.avatarUrl}
                  alt={user.fullName || "User avatar"}
                  className="w-full h-full rounded-full object-cover"
                />
              ) : (
                <div className="w-full h-full rounded-full bg-[#E9F0FF] flex items-center justify-center text-[#2563EB] font-bold text-3xl">
                  {user.fullName ? user.fullName[0].toUpperCase() : "U"}
                </div>
              )}
              <span className="absolute bottom-0 right-0 w-9 h-9 rounded-full bg-[#2563EB] text-white border-2 border-white shadow-md flex items-center justify-center group-hover:scale-105 transition-transform">
                <Camera className="w-4 h-4" />
              </span>
            </button>
          </div>

          <div className="flex flex-wrap items-center justify-center gap-2 mb-3">
            <button
              type="button"
              onClick={handleOpenPicker}
              className="min-h-[40px] px-4 rounded-xl bg-[#E9F0FF] hover:bg-[#dce6ff] text-[#2563EB] text-xs font-bold inline-flex items-center gap-1.5 transition-colors"
            >
              <Upload className="w-3.5 h-3.5" />
              Change Photo
            </button>
            {user.avatarUrl && (
              <button
                type="button"
                disabled={removingPhoto}
                onClick={handleRemoveAvatar}
                className="min-h-[40px] px-3.5 rounded-xl bg-white border border-slate-200 hover:bg-red-50 hover:text-red-600 hover:border-red-200 text-slate-600 text-xs font-bold inline-flex items-center gap-1.5 transition-colors disabled:opacity-50"
              >
                <Trash2 className="w-3.5 h-3.5" />
                {removingPhoto ? "Removing…" : "Remove"}
              </button>
            )}
          </div>

          <h2 className="text-[22px] font-bold text-slate-900 leading-tight mb-1">{user.fullName}</h2>
          <p className="text-[15px] font-medium text-slate-500 mb-1">{user.email}</p>
          {user.phone && <p className="text-[15px] font-bold text-[#2563EB]">{user.phone}</p>}
        </motion.div>

        {/* Edit Profile Form */}
        <div className="bg-white rounded-[24px] shadow-[0_8px_30px_rgb(0,0,0,0.04)] border border-slate-100/50 p-6 flex flex-col gap-5">
          <div>
            <label htmlFor="profile-fullName" className="block text-sm font-bold text-slate-700 mb-1.5">
              Full Name
            </label>
            <input
              id="profile-fullName"
              name="fullName"
              type="text"
              value={user.fullName || ""}
              onChange={(e) => setUser({ ...user, fullName: e.target.value })}
              className="w-full min-h-[46px] px-4 py-3 rounded-xl border border-slate-200 focus:border-[#2563EB] focus:ring-1 focus:ring-[#2563EB] outline-none transition-all font-medium text-slate-900"
              placeholder="Your Name"
            />
          </div>
          <div>
            <label htmlFor="profile-email" className="block text-sm font-bold text-slate-700 mb-1.5">
              Email Address
            </label>
            <input
              id="profile-email"
              name="email"
              type="email"
              value={user.email || ""}
              disabled
              className="w-full min-h-[46px] px-4 py-3 rounded-xl border border-slate-200 bg-slate-50 text-slate-500 font-medium cursor-not-allowed"
            />
          </div>
          <div>
            <label htmlFor="profile-phone" className="block text-sm font-bold text-slate-700 mb-1.5">
              Phone Number
            </label>
            <input
              id="profile-phone"
              name="phone"
              type="tel"
              value={user.phone || ""}
              onChange={(e) => setUser({ ...user, phone: e.target.value })}
              className="w-full min-h-[46px] px-4 py-3 rounded-xl border border-slate-200 focus:border-[#2563EB] focus:ring-1 focus:ring-[#2563EB] outline-none transition-all font-medium text-slate-900"
              placeholder="Your Phone Number"
            />
          </div>

          <button
            type="button"
            disabled={savingProfile}
            onClick={async () => {
              setSavingProfile(true);
              try {
                const payload: { fullName?: string; phone?: string } = {};
                if (user.fullName?.trim()) payload.fullName = user.fullName.trim();
                if (user.phone?.trim()) payload.phone = user.phone.trim();

                const res = await fetch("/api/profile", {
                  method: "PATCH",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify(payload),
                });
                const resData = await res.json().catch(() => ({}));
                if (!res.ok) throw new Error(resData.error || "Failed to update profile");
                if (resData.profile) {
                  setUser((prev) => normalizeProfile(resData.profile, { email: prev.email }));
                }
                toast.success("Profile updated successfully!");
              } catch (error: unknown) {
                const message = error instanceof Error ? error.message : "Failed to update profile";
                toast.error(message);
              } finally {
                setSavingProfile(false);
              }
            }}
            className="w-full min-h-[48px] bg-[#2563EB] hover:bg-blue-700 disabled:opacity-60 text-white font-bold py-3.5 rounded-xl transition-colors flex items-center justify-center shadow-lg shadow-blue-500/30 mt-2"
          >
            {savingProfile ? "Saving…" : "Save Changes"}
          </button>
        </div>

        {/* Help & Support Section */}
        <section
          id="help"
          className="bg-white rounded-[24px] p-5 border border-slate-200/80 shadow-xs space-y-3"
        >
          <h2 className="text-base font-bold text-slate-900">Help &amp; Pickup Guide</h2>
          <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
            Once your print job reaches <strong>Ready</strong> status, open your order card in{" "}
            <strong>My Orders</strong> and show your daily order number or payment receipt at the shop
            counter to collect your printout.
          </p>
        </section>

        {/* Logout Button */}
        <motion.button
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ delay: 0.2 }}
          onClick={() => setShowLogoutModal(true)}
          className="w-full min-h-[52px] bg-[#FEF2F2] border border-[#FECACA] text-[#DC2626] font-bold text-[16px] py-4 rounded-[20px] shadow-sm flex items-center justify-center gap-2 hover:bg-[#FEE2E2] transition-colors mb-4"
        >
          <LogOut className="w-5 h-5" />
          Log Out
        </motion.button>
      </main>

      {/* Crop & Position Photo Modal */}
      <AnimatePresence>
        {previewSrc && (
          <div className="fixed inset-0 z-[70] bg-black/50 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4">
            <motion.div
              initial={{ opacity: 0, y: 24 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 24 }}
              className="w-full sm:max-w-md max-h-[88dvh] overflow-y-auto bg-white rounded-t-3xl sm:rounded-3xl p-5 sm:p-6 pb-[max(1.5rem,calc(env(safe-area-inset-bottom)+1.25rem))] sm:pb-6 shadow-2xl space-y-5"
            >
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-lg font-bold text-slate-900">Adjust Profile Photo</h3>
                  <p className="text-xs text-slate-500">JPG, PNG, or WEBP · Max 5 MB</p>
                </div>
                <button
                  type="button"
                  onClick={handleCancelCrop}
                  aria-label="Cancel photo crop"
                  className="w-9 h-9 bg-slate-100 rounded-full flex items-center justify-center text-slate-500"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {/* Circular Crop Frame */}
              <div className="flex justify-center">
                <div className="relative w-52 h-52 rounded-full overflow-hidden border-4 border-[#2563EB]/20 bg-slate-100 shadow-inner">
                  <img
                    src={previewSrc}
                    alt="Profile preview"
                    className="w-full h-full object-cover select-none pointer-events-none"
                    style={{
                      transform: `translate(${offsetX * 0.3}%, ${offsetY * 0.3}%) scale(${zoom})`,
                      transformOrigin: "center center",
                    }}
                  />
                </div>
              </div>

              {/* Controls */}
              <div className="space-y-3">
                <label className="block text-xs font-bold text-slate-700">
                  <span className="inline-flex items-center gap-1.5 mb-1">
                    <ZoomIn className="w-3.5 h-3.5 text-[#2563EB]" /> Zoom ({zoom.toFixed(1)}×)
                  </span>
                  <input
                    type="range"
                    min={1}
                    max={2.5}
                    step={0.05}
                    value={zoom}
                    onChange={(e) => setZoom(parseFloat(e.target.value))}
                    className="w-full accent-[#2563EB]"
                  />
                </label>

                <div className="grid grid-cols-2 gap-3">
                  <label className="block text-xs font-bold text-slate-700">
                    Horizontal
                    <input
                      type="range"
                      min={-100}
                      max={100}
                      value={offsetX}
                      onChange={(e) => setOffsetX(parseInt(e.target.value, 10))}
                      className="w-full accent-[#2563EB] mt-1"
                    />
                  </label>
                  <label className="block text-xs font-bold text-slate-700">
                    Vertical
                    <input
                      type="range"
                      min={-100}
                      max={100}
                      value={offsetY}
                      onChange={(e) => setOffsetY(parseInt(e.target.value, 10))}
                      className="w-full accent-[#2563EB] mt-1"
                    />
                  </label>
                </div>
              </div>

              <div className="flex gap-3 pt-1">
                <button
                  type="button"
                  disabled={uploadingPhoto}
                  onClick={handleCancelCrop}
                  className="flex-1 min-h-[46px] rounded-2xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-sm"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={uploadingPhoto}
                  onClick={handleSaveAvatar}
                  className="flex-1 min-h-[46px] rounded-2xl bg-[#2563EB] hover:bg-blue-700 disabled:opacity-60 text-white font-bold text-sm shadow-lg shadow-blue-500/25"
                >
                  {uploadingPhoto ? "Uploading…" : "Save Photo"}
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Account Settings Modal / Bottom Sheet */}
      <AnimatePresence>
        {showSettingsModal && (
          <>
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setShowSettingsModal(false)}
              className="fixed inset-0 bg-black/40 z-[70] backdrop-blur-sm"
            />
            <motion.div
              role="dialog"
              aria-modal="true"
              aria-labelledby="student-settings-modal-title"
              initial={{ opacity: 0, scale: 0.96, y: 24 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 24 }}
              className="fixed bottom-0 left-0 right-0 sm:bottom-auto sm:top-1/2 sm:left-1/2 sm:-translate-x-1/2 sm:-translate-y-1/2 bg-white rounded-t-3xl sm:rounded-3xl z-[75] p-6 pb-[max(1.5rem,calc(env(safe-area-inset-bottom)+1.5rem))] sm:pb-6 max-h-[85dvh] overflow-y-auto shadow-2xl sm:w-[440px] sm:max-w-[92vw] space-y-5"
            >
              <div className="flex items-center justify-between">
                <div>
                  <h3
                    id="student-settings-modal-title"
                    className="text-xl font-bold text-slate-900"
                  >
                    Account Settings
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">{user.email}</p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowSettingsModal(false)}
                  aria-label="Close account settings"
                  className="min-w-[44px] min-h-[44px] -mr-2 bg-slate-100 hover:bg-slate-200 rounded-full flex items-center justify-center text-slate-500 transition-colors"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {/* Notifications */}
              <div className="bg-slate-50 rounded-2xl p-4 border border-slate-100 space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2 text-xs font-extrabold uppercase tracking-wider text-slate-500">
                    <Bell className="w-3.5 h-3.5 text-[#2563EB]" />
                    Notifications
                  </div>
                  {loadingPrefs && (
                    <span className="text-[11px] font-medium text-slate-400">Loading…</span>
                  )}
                </div>

                {[
                  {
                    key: "notifyOrderStatus" as const,
                    title: "Order Status Updates",
                    desc: "Alert when prints move to printing or ready",
                  },
                  {
                    key: "soundEnabled" as const,
                    title: "Notification Sound",
                    desc: "Play a chime for live status alerts",
                  },
                  {
                    key: "browserEnabled" as const,
                    title: "Browser Pop-ups",
                    desc: "Show live browser notifications",
                  },
                ].map((item) => {
                  const enabled = notifPrefs[item.key];
                  return (
                    <button
                      key={item.key}
                      type="button"
                      disabled={savingPrefKey === item.key}
                      onClick={() => handleTogglePreference(item.key)}
                      className="w-full flex items-center justify-between gap-3 py-1.5 text-left"
                    >
                      <div>
                        <p className="text-sm font-bold text-slate-900">{item.title}</p>
                        <p className="text-xs text-slate-500">{item.desc}</p>
                      </div>
                      <span
                        className={`relative inline-flex h-6 w-11 shrink-0 rounded-full transition-colors ${
                          enabled ? "bg-[#2563EB]" : "bg-slate-300"
                        }`}
                      >
                        <span
                          className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform mt-0.5 ${
                            enabled ? "translate-x-[22px]" : "translate-x-0.5"
                          }`}
                        />
                      </span>
                    </button>
                  );
                })}
              </div>

              {/* Account & Security */}
              <div className="space-y-2">
                <p className="text-xs font-extrabold uppercase tracking-wider text-slate-500 px-1">
                  Account &amp; Quick Actions
                </p>

                <button
                  type="button"
                  onClick={() => {
                    setShowSettingsModal(false);
                    handleOpenPicker();
                  }}
                  className="w-full min-h-[48px] px-4 py-3 rounded-2xl bg-white border border-slate-200 hover:bg-slate-50 flex items-center justify-between text-left transition-colors"
                >
                  <span className="flex items-center gap-3 text-sm font-bold text-slate-800">
                    <Camera className="w-4 h-4 text-[#2563EB]" />
                    Change Profile Photo
                  </span>
                  <ChevronRight className="w-4 h-4 text-slate-400" />
                </button>

                <button
                  type="button"
                  disabled={sendingResetEmail}
                  onClick={handleSendPasswordReset}
                  className="w-full min-h-[48px] px-4 py-3 rounded-2xl bg-white border border-slate-200 hover:bg-slate-50 disabled:opacity-60 flex items-center justify-between text-left transition-colors"
                >
                  <span className="flex items-center gap-3 text-sm font-bold text-slate-800">
                    <KeyRound className="w-4 h-4 text-[#2563EB]" />
                    {sendingResetEmail ? "Sending Reset Link…" : "Reset Account Password"}
                  </span>
                  <ChevronRight className="w-4 h-4 text-slate-400" />
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setShowSettingsModal(false);
                    router.push("/customer/orders");
                  }}
                  className="w-full min-h-[48px] px-4 py-3 rounded-2xl bg-white border border-slate-200 hover:bg-slate-50 flex items-center justify-between text-left transition-colors"
                >
                  <span className="flex items-center gap-3 text-sm font-bold text-slate-800">
                    <ReceiptText className="w-4 h-4 text-[#2563EB]" />
                    My Orders &amp; Receipts
                  </span>
                  <ChevronRight className="w-4 h-4 text-slate-400" />
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setShowSettingsModal(false);
                    document.getElementById("help")?.scrollIntoView({ behavior: "smooth" });
                  }}
                  className="w-full min-h-[48px] px-4 py-3 rounded-2xl bg-white border border-slate-200 hover:bg-slate-50 flex items-center justify-between text-left transition-colors"
                >
                  <span className="flex items-center gap-3 text-sm font-bold text-slate-800">
                    <HelpCircle className="w-4 h-4 text-[#2563EB]" />
                    Help &amp; Pickup Guide
                  </span>
                  <ChevronRight className="w-4 h-4 text-slate-400" />
                </button>
              </div>

              <button
                type="button"
                onClick={() => {
                  setShowSettingsModal(false);
                  setShowLogoutModal(true);
                }}
                className="w-full min-h-[48px] rounded-2xl bg-[#FEF2F2] border border-[#FECACA] text-[#DC2626] font-bold text-sm flex items-center justify-center gap-2 hover:bg-[#FEE2E2] transition-colors"
              >
                <LogOut className="w-4 h-4" />
                Log Out
              </button>
            </motion.div>
          </>
        )}
      </AnimatePresence>

      {/* Logout Confirmation Modal */}
      <AnimatePresence>
        {showLogoutModal && (
          <>
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setShowLogoutModal(false)}
              className="fixed inset-0 bg-black/40 z-[70] backdrop-blur-sm"
            />
            <motion.div
              role="dialog"
              aria-modal="true"
              aria-labelledby="logout-modal-title"
              initial={{ opacity: 0, scale: 0.96, y: 24 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 24 }}
              className="fixed bottom-0 left-0 right-0 sm:bottom-auto sm:top-1/2 sm:left-1/2 sm:-translate-x-1/2 sm:-translate-y-1/2 bg-white rounded-t-3xl sm:rounded-3xl z-[75] p-6 pb-[max(1.5rem,calc(env(safe-area-inset-bottom)+1.5rem))] sm:pb-6 max-h-[85dvh] overflow-y-auto shadow-2xl sm:w-[400px] sm:max-w-[90vw]"
            >
              <div className="flex items-center justify-between mb-3">
                <h3 id="logout-modal-title" className="text-xl font-bold text-slate-900">
                  Log Out?
                </h3>
                <button
                  type="button"
                  onClick={() => setShowLogoutModal(false)}
                  aria-label="Close logout confirmation"
                  className="min-w-[44px] min-h-[44px] -mr-2 bg-slate-100 hover:bg-slate-200 rounded-full flex items-center justify-center text-slate-500 transition-colors"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
              <p className="text-slate-500 mb-6 font-medium leading-relaxed">
                Are you sure you want to log out of your account?
              </p>

              <div className="flex gap-3">
                <button
                  type="button"
                  onClick={() => setShowLogoutModal(false)}
                  className="flex-1 min-h-[48px] bg-gray-100 text-slate-700 font-bold py-3.5 rounded-[16px] hover:bg-gray-200 transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleLogout}
                  className="flex-1 min-h-[48px] bg-red-600 text-white font-bold py-3.5 rounded-[16px] hover:bg-red-700 transition-colors shadow-sm"
                >
                  Log Out
                </button>
              </div>
            </motion.div>
          </>
        )}
      </AnimatePresence>
    </div>
  );
}
