"use client";

import React, { useEffect, useState } from "react";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { motion } from "framer-motion";
import { 
  ArrowLeft, Share, Heart, MapPin, Star, Phone, Navigation,
  Clock, Zap, FileText, Palette, Book, Layers, ScanFace
} from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import ShopStarRater from "./ShopStarRater";
import { formatDistanceAway } from "@/lib/shops/distance";

interface ShopDetails {
  id: string;
  name: string;
  address: string;
  latitude: number;
  longitude: number;
  phone: string;
  rating: number | null;
  rating_count: number;
  distanceKm: number;
  estimatedWaitMins: number;
  queueStatus: string;
  openUntil: string;
  description: string;
  coverImages: string[];
  services: string[];
  autoPrintEnabled: boolean;
  paymentReady?: boolean;
  orderReady?: boolean;
  paymentUnavailableReason?: string | null;
}

const SERVICE_ICONS: Record<string, React.ReactNode> = {
  "B&W": <FileText className="w-6 h-6 text-slate-700" />,
  "Color": <Palette className="w-6 h-6 text-blue-500" />,
  "Binding": <Book className="w-6 h-6 text-purple-500" />,
  "Lamination": <Layers className="w-6 h-6 text-emerald-500" />,
  "Spiral Bind": <Book className="w-6 h-6 text-orange-500" />,
  "Scanning": <ScanFace className="w-6 h-6 text-indigo-500" />,
  "Photocopy": <FileText className="w-6 h-6 text-slate-500" />,
  "Passport Photos": <ScanFace className="w-6 h-6 text-rose-500" />,
};

export default function ShopDetailsClient({ shopId }: { shopId: string }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [isFavorite, setIsFavorite] = useState(false);

  const { data: shop = null, isPending: loading } = useQuery<ShopDetails | null>({
    queryKey: ["shop-details", shopId],
    staleTime: 20_000,
    queryFn: async () => {
      const res = await fetch(`/api/shops/${shopId}`);
      if (!res.ok) throw new Error("Shop not found");
      return (await res.json()) as ShopDetails;
    },
  });

  useEffect(() => {
    // Subscribe to realtime queue_status updates
    const supabase = createClient();
    const channel = supabase
      .channel(`shop-${shopId}`)
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "shops", filter: `id=eq.${shopId}` }, (payload) => {
        queryClient.setQueryData<ShopDetails | null>(["shop-details", shopId], (prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            queueStatus:
              payload.new.queue_status === "busy"
                ? "Busy"
                : payload.new.queue_status === "moderate"
                  ? "Moderate"
                  : "Quiet",
          };
        });
      })
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [queryClient, shopId]);

  if (loading) {
    return (
      <div className="min-h-screen bg-white p-4 animate-pulse">
        <div className="h-10 w-full bg-slate-100 rounded-lg mb-6"></div>
        <div className="h-48 w-full bg-slate-100 rounded-3xl mb-6"></div>
        <div className="h-8 w-2/3 bg-slate-100 rounded mb-4"></div>
        <div className="h-4 w-1/2 bg-slate-100 rounded mb-8"></div>
        <div className="flex gap-2 mb-8">
          <div className="h-8 w-20 bg-slate-100 rounded-full"></div>
          <div className="h-8 w-24 bg-slate-100 rounded-full"></div>
          <div className="h-8 w-32 bg-slate-100 rounded-full"></div>
        </div>
        <div className="grid grid-cols-4 gap-4">
          {[1,2,3,4].map(i => <div key={i} className="h-16 bg-slate-100 rounded-2xl"></div>)}
        </div>
      </div>
    );
  }

  if (!shop) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center bg-white">
        <h1 className="text-xl font-bold mb-4">Shop not found</h1>
        <button onClick={() => router.replace("/customer/shops")} className="text-blue-600 font-medium">Back to Dashboard</button>
      </div>
    );
  }

  const handleShare = async () => {
    if (navigator.share) {
      try {
        await navigator.share({
          title: shop.name,
          text: `Check out ${shop.name} on YourPrinter!`,
          url: window.location.href,
        });
      } catch (err) {
        console.error("Share failed", err);
      }
    }
  };

  const getQueueColor = (status: string) => {
    if (status?.toLowerCase() === "busy") return "bg-rose-100 text-rose-600";
    if (status?.toLowerCase() === "moderate") return "bg-orange-100 text-orange-600";
    return "bg-emerald-100 text-emerald-600";
  };

  return (
    <div className="min-h-screen bg-white pb-32 font-sans">
      {/* Header */}
      <header className="sticky top-0 z-40 bg-white/90 backdrop-blur-md px-4 py-3 flex items-center justify-between max-w-3xl mx-auto">
        <button 
          type="button"
          onClick={() => router.replace("/customer/shops")} 
          aria-label="Back to dashboard"
          className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-full hover:bg-slate-100 transition"
        >
          <ArrowLeft className="w-6 h-6 text-slate-800" />
        </button>
        <div className="flex items-center gap-2">
          <button 
            type="button"
            onClick={handleShare}
            aria-label="Share shop"
            className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-full hover:bg-slate-100 transition"
          >
            <Share className="w-5 h-5 text-slate-800" />
          </button>
          <button 
            type="button"
            onClick={() => setIsFavorite(!isFavorite)}
            aria-label={isFavorite ? "Remove from favorites" : "Add to favorites"}
            className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-full hover:bg-slate-100 transition"
          >
            <Heart className={`w-6 h-6 ${isFavorite ? "fill-rose-500 text-rose-500" : "text-slate-800"}`} />
          </button>
        </div>
      </header>

      <div className="max-w-3xl mx-auto">
        {/* Cover Image */}
        <div className="px-4 mb-6">
        <div className="relative w-full h-[220px] rounded-[24px] overflow-hidden shadow-sm">
          {shop.coverImages && shop.coverImages.length > 0 ? (
            <Image
              src={shop.coverImages[0]}
              alt={shop.name}
              fill
              className="object-cover"
            />
          ) : (
            <div className="w-full h-full bg-slate-200 flex items-center justify-center text-slate-400">
              No Image
            </div>
          )}
          {/* Mock Logo Overlay */}
          <div className="absolute inset-0 bg-black/20 flex items-center justify-center">
             <div className="bg-[#1e40af] text-white px-4 py-2 flex items-center gap-2 rounded-lg font-bold shadow-lg transform -rotate-2">
                <FileText className="w-5 h-5" />
                <span className="text-sm tracking-wider uppercase">{shop.name}</span>
             </div>
          </div>
        </div>
      </div>

      <div className="px-5">
        {/* Basic Info */}
        <div className="flex items-start justify-between mb-2">
          <h1 className="text-2xl font-bold text-slate-900 leading-tight pr-4">{shop.name}</h1>
          <div className="flex items-center gap-1 shrink-0 pt-1">
            <Star className="w-5 h-5 fill-blue-600 text-blue-600" />
            <span className="font-bold text-slate-900">
              {shop.rating !== null && shop.rating !== undefined ? shop.rating.toFixed(1) : "New"}
            </span>
            <span className="text-slate-500 text-sm">({shop.rating_count || 0})</span>
          </div>
        </div>

        <div className="flex items-start gap-2 mb-4 text-slate-600">
          <MapPin className="w-5 h-5 shrink-0 mt-0.5 text-blue-600" />
          <span className="text-[15px]">{shop.address}</span>
        </div>

        <div className="flex items-center gap-2 text-slate-500 text-sm mb-6">
          <span>
            {formatDistanceAway(
              typeof shop.distanceKm === "number" && shop.distanceKm > 0
                ? Math.round(shop.distanceKm * 1000)
                : null
            )}
          </span>
          {typeof shop.distanceKm === "number" && shop.distanceKm > 0 && (
            <>
              <span className="w-1 h-1 rounded-full bg-slate-300"></span>
              <span className="flex items-center gap-1">
                🚶 Walking {Math.ceil(shop.distanceKm * 12)} min
              </span>
            </>
          )}
        </div>

        {/* Badges */}
        <div className="flex flex-wrap gap-2 mb-8">
          <div className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full text-sm font-semibold ${getQueueColor(shop.queueStatus)}`}>
            <span className="text-base leading-none">😊</span>
            {shop.queueStatus}
          </div>
          <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-full text-sm font-semibold bg-blue-50 text-blue-600">
            <Clock className="w-4 h-4" />
            Ready in {shop.estimatedWaitMins} min
          </div>
          {shop.autoPrintEnabled && (
            <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-full text-sm font-semibold bg-purple-50 text-purple-600">
              <Zap className="w-4 h-4 fill-purple-600" />
              24/7 AutoPrint
            </div>
          )}
        </div>

        {/* Optional Quick Star Rating */}
        <ShopStarRater
          shopId={shop.id}
          shopName={shop.name}
          initialRating={shop.rating}
          initialCount={shop.rating_count || 0}
          variant="card"
          onRated={(next) => {
            queryClient.setQueryData<ShopDetails | null>(["shop-details", shopId], (prev) =>
              prev
                ? {
                    ...prev,
                    rating: next.ratingAvg,
                    rating_count: next.ratingCount,
                  }
                : prev
            );
          }}
        />

        {/* Services */}
        <div className="mb-8">
          <h2 className="text-lg font-bold text-slate-900 mb-4">Services</h2>
          <div className="flex gap-4 overflow-x-auto pb-4 hide-scrollbar">
            {shop.services?.map((service) => (
              <div key={service} className="flex flex-col items-center gap-2 min-w-[70px]">
                <div className="w-14 h-14 rounded-full bg-slate-50 border border-slate-100 flex items-center justify-center shadow-sm">
                  {SERVICE_ICONS[service] || <FileText className="w-6 h-6 text-slate-400" />}
                </div>
                <span className="text-xs font-semibold text-slate-700 text-center">{service}</span>
              </div>
            ))}
          </div>
        </div>

        {/* About */}
        <div className="mb-8">
          <h2 className="text-lg font-bold text-slate-900 mb-3">About</h2>
          <p className="text-slate-600 text-[15px] leading-relaxed">
            {shop.description}
          </p>
        </div>

        {/* Action Buttons (Secondary) */}
        <div className="flex gap-3 mb-8">
          <button 
            onClick={() => window.open(`https://maps.google.com/?q=${shop.latitude},${shop.longitude}`, '_blank')}
            className="flex-1 flex items-center justify-center gap-2 py-3.5 rounded-xl border border-slate-200 text-blue-600 font-semibold active:bg-slate-50 transition"
          >
            <Navigation className="w-5 h-5" />
            Directions
          </button>
          <button 
            onClick={() => window.location.href = `tel:${shop.phone}`}
            className="flex-1 flex items-center justify-center gap-2 py-3.5 rounded-xl bg-blue-600 text-white font-semibold shadow-md active:bg-blue-700 transition"
          >
            <Phone className="w-5 h-5" />
            Call Shop
          </button>
        </div>
      </div>
      </div>

      {/* Sticky Bottom Primary Action */}
      <div className="fixed bottom-0 left-0 lg:left-[256px] right-0 p-4 bg-white/95 backdrop-blur-md border-t border-slate-100 pb-[max(1rem,env(safe-area-inset-bottom))] shadow-[0_-10px_40px_rgba(0,0,0,0.05)] z-40">
        <div className="max-w-3xl mx-auto">
          {shop.orderReady ?? shop.paymentReady ? (
            <motion.button 
              whileTap={{ scale: 0.98 }}
              onClick={() => router.push(`/customer/upload?shopId=${shop.id}`)}
              className="w-full min-h-[48px] bg-[#2A5BE9] hover:bg-[#1f4cd9] text-white font-bold text-base sm:text-lg py-3.5 rounded-[20px] shadow-xl shadow-[#2A5BE9]/20 transition-colors flex items-center justify-center gap-2"
            >
              <FileText className="w-5 h-5" />
              Upload &amp; Print
            </motion.button>
          ) : (
            <div className="w-full bg-slate-100 text-slate-600 font-medium text-center py-3.5 px-4 rounded-[20px] border border-slate-200 flex flex-col items-center justify-center">
              <span className="text-sm font-semibold">
                {shop.paymentUnavailableReason || "This shop is currently completing setup and cannot accept orders yet."}
              </span>
            </div>
          )}
        </div>
      </div>

    </div>
  );
}
