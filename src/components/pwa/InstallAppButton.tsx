"use client";

import React, { useState } from "react";
import { Download, Smartphone, CheckCircle2, Share, ChevronRight } from "lucide-react";
import { usePwaInstall } from "./PwaProvider";

interface InstallAppButtonProps {
  variant?: "menu-item" | "card";
}

export default function InstallAppButton({ variant = "menu-item" }: InstallAppButtonProps) {
  const { canPrompt, isInstalled, isIos, promptInstall } = usePwaInstall();
  const [showInstructions, setShowInstructions] = useState(false);

  const handleClick = async () => {
    if (isInstalled) return;
    if (canPrompt) {
      await promptInstall();
      return;
    }
    setShowInstructions((prev) => !prev);
  };

  if (variant === "card") {
    return (
      <div className="rounded-2xl border border-[#2A5BE9]/20 bg-[#E9F0FF]/50 p-3.5 space-y-2.5">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-[#2A5BE9] text-white flex items-center justify-center shrink-0">
              {isInstalled ? <CheckCircle2 className="w-4 h-4" /> : <Smartphone className="w-4 h-4" />}
            </div>
            <div className="min-w-0">
              <p className="text-xs font-black text-slate-900 truncate">
                {isInstalled ? "YourPrinter App Installed" : "Install YourPrinter App"}
              </p>
              <p className="text-[11px] text-slate-600 truncate">
                {isInstalled
                  ? "Running in standalone app mode"
                  : "Fast full-screen access from your home screen"}
              </p>
            </div>
          </div>
          {!isInstalled && (
            <button
              type="button"
              onClick={handleClick}
              className="min-h-[40px] px-3 rounded-xl bg-[#2A5BE9] hover:bg-[#1e4cd4] text-white text-xs font-bold shrink-0 inline-flex items-center gap-1.5 transition-colors"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{canPrompt ? "Install" : "How to Install"}</span>
            </button>
          )}
        </div>

        {!isInstalled && showInstructions && !canPrompt && (
          <div className="rounded-xl bg-white border border-slate-200/80 p-3 text-xs text-slate-700 space-y-1">
            {isIos ? (
              <>
                <p className="font-bold text-slate-900 flex items-center gap-1.5">
                  <Share className="w-3.5 h-3.5 text-[#2A5BE9]" />
                  Install on iPhone / iPad
                </p>
                <p>1. Tap the Share button in Safari.</p>
                <p>2. Scroll down and tap &ldquo;Add to Home Screen&rdquo;.</p>
              </>
            ) : (
              <>
                <p className="font-bold text-slate-900">Install on Android / Desktop</p>
                <p>Open your browser menu (&vellip;) and tap &ldquo;Install app&rdquo; or &ldquo;Add to Home screen&rdquo;.</p>
              </>
            )}
          </div>
        )}
      </div>
    );
  }

  if (isInstalled) {
    return (
      <div className="w-full min-h-[44px] flex items-center justify-between px-3.5 py-2.5 rounded-2xl bg-emerald-50 border border-emerald-200/70 text-emerald-800">
        <span className="flex items-center gap-2.5 text-xs font-bold">
          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          YourPrinter App Installed
        </span>
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <button
        type="button"
        onClick={handleClick}
        className="w-full min-h-[44px] flex items-center justify-between px-3.5 py-2.5 rounded-2xl bg-[#E9F0FF]/70 hover:bg-[#E9F0FF] border border-[#2A5BE9]/20 text-slate-900 transition-colors text-left"
      >
        <span className="flex items-center gap-2.5 min-w-0">
          <Smartphone className="w-4 h-4 text-[#2A5BE9] shrink-0" />
          <span className="text-xs font-bold truncate">Install YourPrinter App</span>
        </span>
        <ChevronRight className="w-4 h-4 text-[#2A5BE9] shrink-0" />
      </button>

      {showInstructions && !canPrompt && (
        <div className="rounded-xl bg-slate-50 border border-slate-200 p-3 text-xs text-slate-700 space-y-1">
          {isIos ? (
            <>
              <p className="font-bold text-slate-900">Add to Home Screen (iPhone)</p>
              <p>Tap Share in Safari, then choose &ldquo;Add to Home Screen&rdquo;.</p>
            </>
          ) : (
            <>
              <p className="font-bold text-slate-900">Install App</p>
              <p>Open your browser menu (&vellip;) and select &ldquo;Install app&rdquo; or &ldquo;Add to Home screen&rdquo;.</p>
            </>
          )}
        </div>
      )}
    </div>
  );
}
