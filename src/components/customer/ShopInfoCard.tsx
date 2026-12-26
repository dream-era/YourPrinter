"use client";

import React from "react";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { motion, AnimatePresence } from "framer-motion";
import { Star, Cloud, Clock, MapPin, X } from "lucide-react";
import type { MapShop } from "@/features/discovery/use-map-shops";
import { formatDistanceAway } from "@/lib/shops/distance";

interface ShopInfoCardProps {
  shop: MapShop | null;
  onClose: () => void;
}

export default function ShopInfoCard({ shop, onClose }: ShopInfoCardProps) {
  const router = useRouter();

  if (!shop) return null;

  const handleUpload = () => {
    router.push(`/customer/upload?shopId=${shop.id}`);
  };

  const getStatusColor = (status: string) => {
    switch (status) {
      case "Quiet": return "text-emerald-700 bg-emerald-50 border-emerald-200";
      case "Moderate": return "text-orange-700 bg-orange-50 border-orange-200";
      case "Busy": return "text-red-700 bg-red-50 border-red-200";
      case "24/7": return "text-[#2A5BE9] bg-[#E9F0FF] border-[#A5B4DE]";
      default: return "text-slate-600 bg-slate-50 border-slate-200";
    }
  };

  return (
    <AnimatePresence>
      <motion.div
        initial={{ y: 80, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
        exit={{ y: 80, opacity: 0 }}
        transition={{ type: "spring", damping: 25, stiffness: 220 }}
        className="absolute bottom-[88px] lg:bottom-6 left-3 right-3 sm:left-1/2 sm:-translate-x-1/2 sm:w-[420px] max-w-full bg-white rounded-3xl shadow-2xl p-4 border border-slate-100 z-40"
      >
        <div className="flex gap-3.5 items-start">
          <button
            type="button"
            onClick={() => router.push(`/customer/shops/${shop.id}`)}
            className="relative w-20 h-20 sm:w-24 sm:h-24 rounded-2xl overflow-hidden shrink-0 bg-slate-100 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2A5BE9]"
          >
            {shop.image ? (
              <Image src={shop.image} alt={shop.name} fill className="object-cover" />
            ) : (
              <div className="w-full h-full bg-[#E9F0FF] flex items-center justify-center">
                <span className="text-[#2A5BE9] font-bold text-xs">Shop</span>
              </div>
            )}
          </button>

          <div className="flex-1 min-w-0">
            <div className="flex items-start justify-between gap-2">
              <button
                type="button"
                onClick={() => router.push(`/customer/shops/${shop.id}`)}
                className="font-bold text-base sm:text-lg text-slate-900 truncate text-left hover:text-[#2A5BE9] transition-colors"
              >
                {shop.name}
              </button>
              <div className="flex items-center gap-1 shrink-0">
                <div className="flex items-center gap-1 bg-[#E9F0FF] px-2 py-0.5 rounded-lg">
                  <Star className="w-3.5 h-3.5 text-[#2A5BE9] fill-[#2A5BE9]" />
                  <span className="text-xs font-bold text-slate-900">
                    {shop.rating !== null ? shop.rating.toFixed(1) : "New"}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={onClose}
                  aria-label="Close shop preview"
                  className="w-9 h-9 min-w-[44px] min-h-[44px] -mr-2 -mt-2 flex items-center justify-center rounded-full text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 mt-1 text-xs sm:text-sm text-slate-500 font-medium">
              <span className="flex items-center gap-1">
                <MapPin className="w-3.5 h-3.5 text-[#4B74E5] shrink-0" />
                {formatDistanceAway(shop.distanceMeters)}
              </span>
              {shop.address && (
                <>
                  <span className="w-1 h-1 rounded-full bg-slate-300" />
                  <span className="truncate max-w-[160px]">{shop.address}</span>
                </>
              )}
              <span className="w-1 h-1 rounded-full bg-slate-300" />
              <span className="flex items-center gap-1"><Clock className="w-3.5 h-3.5" /> ~{shop.estimatedWaitMins} min</span>
              {shop.startingPricePaise !== null && (
                <>
                  <span className="w-1 h-1 rounded-full bg-slate-300" />
                  <span className="font-bold text-slate-900">From ₹{(shop.startingPricePaise / 100).toFixed(2)}</span>
                </>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2 mt-2.5">
              <span className={`px-2.5 py-1 rounded-full text-xs font-bold border ${getStatusColor(shop.queueStatus)}`}>
                {shop.queueStatus}
              </span>
              <span className="text-xs font-medium text-slate-500">
                {shop.openUntil}
              </span>
            </div>
          </div>
        </div>

        <div className="mt-4 grid grid-cols-2 gap-2.5">
          <button
            type="button"
            onClick={() => router.push(`/customer/shops/${shop.id}`)}
            className="min-h-[44px] px-4 rounded-2xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 font-bold text-sm transition-colors"
          >
            View Details
          </button>
          <button
            type="button"
            disabled={!shop.acceptingOrders}
            title={shop.unavailableReason || undefined}
            onClick={handleUpload}
            className="min-h-[44px] px-4 bg-[#2A5BE9] hover:bg-[#1f4cd9] disabled:bg-slate-200 disabled:text-slate-500 disabled:cursor-not-allowed disabled:shadow-none text-white font-bold text-sm rounded-2xl flex items-center justify-center gap-2 transition-colors shadow-lg shadow-[#2A5BE9]/25"
          >
            <Cloud className="w-4 h-4" />
            {shop.acceptingOrders ? "Order Prints" : "Setup Pending"}
          </button>
        </div>
      </motion.div>
    </AnimatePresence>
  );
}
