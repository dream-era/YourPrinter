"use client";

import React, { useState, useEffect, useMemo } from "react";
import dynamic from "next/dynamic";
import Image from "next/image";
import {
  Search,
  Bell,
  MapPin,
  Printer,
  LocateFixed,
  List,
  Map as MapIcon,
  Star,
  ArrowRight,
  Store,
  History,
  Navigation,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { motion } from "framer-motion";
import { createClient } from "@/lib/supabase/client";
import { useMapShops, MapShop } from "@/features/discovery/use-map-shops";
import {
  distanceBetweenMeters,
  formatDistanceAway,
  isValidCoordinatePair,
} from "@/lib/shops/distance";
import ShopInfoCard from "./ShopInfoCard";
import ShopStarRater, { type RatingUpdateResult } from "./ShopStarRater";

const ShopMapCanvas = dynamic(() => import("./ShopMapCanvas"), {
  ssr: false,
  loading: () => (
    <div className="w-full h-full bg-slate-100 flex flex-col items-center justify-center gap-2">
      <div className="w-8 h-8 rounded-full border-3 border-slate-200 border-t-[#2A5BE9] animate-spin" />
      <p className="text-xs font-semibold text-slate-500">Loading interactive map…</p>
    </div>
  ),
});

const DEFAULT_CENTER = {
  latitude: 19.1334,
  longitude: 72.9133,
  zoom: 14,
};

const FILTERS = ["All", "Open Now", "24/7", "Nearest", "Quiet"];

interface RecentShopItem {
  id: string;
  name: string;
  address?: string | null;
  logo_url?: string | null;
  lastOrderStatus?: string;
}

export default function MapScreen() {
  const [viewState, setViewState] = useState(DEFAULT_CENTER);
  const [activeFilter, setActiveFilter] = useState("All");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedShopId, setSelectedShopId] = useState<string | null>(null);
  const [userLocation, setUserLocation] = useState<{ latitude: number; longitude: number } | null>(null);
  const [mobileView, setMobileView] = useState<"list" | "map">("list");
  const [isDesktopViewport, setIsDesktopViewport] = useState(false);

  useEffect(() => {
    const mq = window.matchMedia("(min-width: 1024px)");
    setIsDesktopViewport(mq.matches);
    const onChange = (e: MediaQueryListEvent) => setIsDesktopViewport(e.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  // Location permission states: idle | requested | granted | denied | manual
  const [locationStatus, setLocationStatus] = useState<"idle" | "requested" | "granted" | "denied" | "manual">("idle");
  const [isGeocoding, setIsGeocoding] = useState(false);
  const [ratingOverrides, setRatingOverrides] = useState<Record<string, RatingUpdateResult>>({});

  // Recent real shops & active order count from Supabase (RLS-scoped)
  const [recentShops, setRecentShops] = useState<RecentShopItem[]>([]);
  const [activeOrderCount, setActiveOrderCount] = useState<number>(0);

  useEffect(() => {
    let mounted = true;
    const supabase = createClient();

    async function loadRecent() {
      try {
        const { data: { user } } = await supabase.auth.getUser();
        if (!user) return;

        const { data: orders } = await supabase
          .from("orders")
          .select("id, status, created_at, shop:shops(id, name, address, logo_url)")
          .eq("student_id", user.id)
          .order("created_at", { ascending: false })
          .limit(6);

        if (!mounted || !orders) return;

        const activeCount = orders.filter((o: any) =>
          ["pending_payment", "accepted", "printing", "ready"].includes(o.status)
        ).length;
        setActiveOrderCount(activeCount);

        const seen = new Set<string>();
        const uniqueShops: RecentShopItem[] = [];
        for (const o of orders as any[]) {
          const shopObj = Array.isArray(o.shop) ? o.shop[0] : o.shop;
          if (shopObj?.id && !seen.has(shopObj.id)) {
            seen.add(shopObj.id);
            uniqueShops.push({
              id: shopObj.id,
              name: shopObj.name,
              address: shopObj.address,
              logo_url: shopObj.logo_url,
              lastOrderStatus: o.status,
            });
          }
        }
        setRecentShops(uniqueShops.slice(0, 4));
      } catch {
        // Non-critical convenience shortcut; fail quietly
      }
    }

    loadRecent();
    return () => {
      mounted = false;
    };
  }, []);

  const { shops, loading } = useMapShops(
    userLocation?.latitude,
    userLocation?.longitude,
    searchQuery,
    activeFilter,
    { loadAllWhenNoLocation: true, limit: 40 }
  );

  // Auto-detect GPS when browser permission was already granted, and center map on
  // first valid shop coordinate if location isn't shared yet so map never opens blank.
  useEffect(() => {
    if (typeof navigator !== "undefined" && navigator.permissions?.query) {
      navigator.permissions
        .query({ name: "geolocation" })
        .then((perm) => {
          if (perm.state === "granted") {
            navigator.geolocation.getCurrentPosition(
              (position) => {
                const { latitude, longitude } = position.coords;
                setViewState({ latitude, longitude, zoom: 14 });
                setUserLocation({ latitude, longitude });
                setLocationStatus("granted");
              },
              () => {}
            );
          } else if (perm.state === "denied") {
            setLocationStatus("denied");
          }
        })
        .catch(() => {});
    }
  }, []);

  useEffect(() => {
    if (userLocation || shops.length === 0) return;
    const firstMappable = shops.find((s) => s.latitude !== 0 && s.longitude !== 0);
    if (firstMappable) {
      setViewState((prev) => ({
        ...prev,
        latitude: firstMappable.latitude,
        longitude: firstMappable.longitude,
        zoom: 12,
      }));
    }
  }, [shops, userLocation]);

  const router = useRouter();
  const [isFindingNearest, setIsFindingNearest] = useState(false);

  const handleFindNearestFromHome = () => {
    if (isFindingNearest) return;

    if (userLocation && isValidCoordinatePair(userLocation.latitude, userLocation.longitude)) {
      router.push(
        `/customer/discover?filter=Nearest&lat=${userLocation.latitude}&lng=${userLocation.longitude}`
      );
      return;
    }

    if (typeof navigator === "undefined" || !("geolocation" in navigator)) {
      toast.info("Enable location access to find nearby print shops.");
      router.push("/customer/discover?filter=Nearest&location=denied");
      return;
    }

    setIsFindingNearest(true);
    navigator.geolocation.getCurrentPosition(
      (position) => {
        const { latitude, longitude } = position.coords;
        setViewState({ latitude, longitude, zoom: 14 });
        setUserLocation({ latitude, longitude });
        setLocationStatus("granted");
        setIsFindingNearest(false);
        router.push(`/customer/discover?filter=Nearest&lat=${latitude}&lng=${longitude}`);
      },
      () => {
        setLocationStatus("denied");
        setIsFindingNearest(false);
        toast.info("Enable location access to find nearby print shops.");
        router.push("/customer/discover?filter=Nearest&location=denied");
      },
      { enableHighAccuracy: false, timeout: 6000, maximumAge: 60000 }
    );
  };

  const handleUseMyLocation = () => {
    if (!("geolocation" in navigator)) {
      toast.error("Geolocation is not supported by your browser");
      return;
    }
    setLocationStatus("requested");
    toast.loading("Finding your location...", { id: "geo" });

    navigator.geolocation.getCurrentPosition(
      (position) => {
        const { latitude, longitude } = position.coords;
        setViewState({ latitude, longitude, zoom: 14 });
        setUserLocation({ latitude, longitude });
        setLocationStatus("granted");
        toast.success("Location found!", { id: "geo" });
      },
      () => {
        setLocationStatus("denied");
        toast.error("Location permission denied. Please enable it or search manually.", { id: "geo" });
      }
    );
  };

  const handleManualSearch = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!searchQuery.trim()) return;

    setLocationStatus("manual");
    setIsGeocoding(true);

    try {
      const res = await fetch(
        `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(searchQuery)}&format=json&limit=1`
      );
      const data = await res.json();

      if (data && data.length > 0) {
        const lat = parseFloat(data[0].lat);
        const lon = parseFloat(data[0].lon);

        setViewState({ latitude: lat, longitude: lon, zoom: 14 });
        setUserLocation({ latitude: lat, longitude: lon });
      } else {
        toast.error("Could not find that location. Please try another area or city.");
      }
    } catch {
      toast.error("Search failed. Please try again.");
    } finally {
      setIsGeocoding(false);
    }
  };

  const handleFindNearest = () => {
    if (!userLocation) {
      handleUseMyLocation();
      return;
    }

    let closestShop: MapShop | null = null;
    let minDistanceMeters = 25000;

    for (const shop of shops) {
      const dist = distanceBetweenMeters(
        userLocation.latitude,
        userLocation.longitude,
        shop.latitude,
        shop.longitude
      );
      if (dist !== null && dist < minDistanceMeters) {
        minDistanceMeters = dist;
        closestShop = shop;
      }
    }

    if (closestShop) {
      setSelectedShopId(closestShop.id);
      setViewState({
        latitude: closestShop.latitude,
        longitude: closestShop.longitude,
        zoom: 15,
      });
      toast.success(`Found ${closestShop.name} nearby!`);
    } else {
      toast.info("No nearby print shops found within 25km.");
    }
  };

  const handleRecenterMap = () => {
    if (userLocation) {
      setViewState({
        latitude: userLocation.latitude,
        longitude: userLocation.longitude,
        zoom: 14,
      });
      return;
    }
    const firstMappable = shops.find((s) => s.latitude !== 0 && s.longitude !== 0);
    if (firstMappable) {
      setViewState({
        latitude: firstMappable.latitude,
        longitude: firstMappable.longitude,
        zoom: 12,
      });
    }
    handleUseMyLocation();
  };

  const filteredShops = shops;
  const selectedShop = useMemo(() => {
    return shops.find((s) => s.id === selectedShopId) || null;
  }, [shops, selectedShopId]);

  const handleMarkerClick = (e: any, shop: MapShop) => {
    e.originalEvent.stopPropagation();
    setSelectedShopId(shop.id);
  };

  const getMarkerColor = (status: string) => {
    switch (status) {
      case "Quiet":
        return "bg-emerald-500";
      case "Moderate":
        return "bg-orange-500";
      case "Busy":
        return "bg-red-500";
      case "24/7":
        return "bg-[#2A5BE9]";
      default:
        return "bg-slate-500";
    }
  };

  const getBadgeStyle = (status: string) => {
    switch (status) {
      case "Quiet":
        return "bg-emerald-50 text-emerald-700 border-emerald-200";
      case "Moderate":
        return "bg-orange-50 text-orange-700 border-orange-200";
      case "Busy":
        return "bg-red-50 text-red-700 border-red-200";
      case "24/7":
        return "bg-[#E9F0FF] text-[#2A5BE9] border-[#A5B4DE]";
      default:
        return "bg-slate-100 text-slate-600 border-slate-200";
    }
  };

  return (
    <div className="flex flex-col lg:flex-row w-full min-h-full lg:h-full bg-[#F8FAFC] overflow-x-hidden">
      {/* Left / Main Discovery Panel */}
      <section
        aria-label="Shop discovery"
        className={`flex flex-col w-full lg:w-[430px] xl:w-[470px] shrink-0 bg-[#F8FAFC] lg:bg-white lg:border-r lg:border-slate-200/80 lg:h-full lg:overflow-y-auto ${
          mobileView === "map" ? "lg:flex" : "flex"
        }`}
      >
        {/* Top Mobile/Tablet Compact Header + Controls */}
        <div className="sticky top-0 z-20 bg-white/95 backdrop-blur-md border-b border-slate-100 px-4 pt-4 pb-3 space-y-3">
          <div className="flex items-center justify-between gap-2 lg:hidden">
            <div className="flex items-center gap-2 min-w-0">
              <div className="relative w-8 h-8 rounded-xl overflow-hidden bg-[#E9F0FF] p-1 shrink-0 shadow-xs">
                <Image src="/logo.png" alt="YourPrinter" fill className="object-contain" />
              </div>
              <div className="min-w-0">
                <span className="font-black text-lg text-slate-900 tracking-tight truncate block">
                  YourPrinter
                </span>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <Link
                href="/customer/orders"
                aria-label="My Orders"
                className="relative min-w-[44px] min-h-[44px] bg-slate-50 hover:bg-slate-100 rounded-full flex items-center justify-center border border-slate-200/70 transition-colors"
              >
                <Bell className="w-5 h-5 text-slate-700" />
                {activeOrderCount > 0 && (
                  <span className="absolute top-1.5 right-1.5 w-2.5 h-2.5 rounded-full bg-[#2A5BE9] ring-2 ring-white" />
                )}
              </Link>
              <Link
                href="/customer/profile"
                aria-label="Profile"
                className="min-w-[44px] min-h-[44px] rounded-full bg-[#E9F0FF] text-[#2A5BE9] flex items-center justify-center font-bold text-sm border border-[#A5B4DE]/50"
              >
                ME
              </Link>
            </div>
          </div>

          <div className="hidden lg:flex items-center justify-between">
            <div>
              <h1 className="text-xl font-black text-slate-900 tracking-tight">Find Print Shops</h1>
              <p className="text-xs font-medium text-slate-500">
                Search nearby shops, live crowd, and upload PDFs
              </p>
            </div>
            <Link
              href="/customer/orders"
              className="min-h-[44px] px-3 rounded-xl bg-[#E9F0FF] hover:bg-[#dce6ff] text-[#2A5BE9] font-bold text-xs flex items-center gap-1.5 transition-colors"
            >
              <History className="w-4 h-4" />
              Orders {activeOrderCount > 0 ? `(${activeOrderCount})` : ""}
            </Link>
          </div>

          {/* Search Form */}
          <form onSubmit={handleManualSearch} className="relative flex items-center gap-2">
            <div className="relative flex-1 min-w-0">
              <Search className="h-4 w-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                aria-label="Search city, area, or pincode"
                className="block w-full min-h-[44px] pl-10 pr-3 py-2.5 bg-slate-50 border border-slate-200 rounded-2xl text-sm text-slate-900 placeholder-slate-400 focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#2A5BE9]/20 focus:border-[#2A5BE9] transition-all"
                placeholder="Search city, campus, area, or pincode..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
            </div>
            <button
              type="submit"
              disabled={isGeocoding || !searchQuery.trim()}
              className="min-h-[44px] min-w-[44px] px-4 bg-[#2A5BE9] hover:bg-[#1f4cd9] text-white text-sm font-bold rounded-2xl transition-colors disabled:opacity-45 shrink-0"
            >
              {isGeocoding ? "..." : "Go"}
            </button>
          </form>

          {/* View Switcher (Mobile/Tablet) + Location Button */}
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={handleUseMyLocation}
              className="min-h-[44px] px-3.5 rounded-xl bg-[#E9F0FF]/80 hover:bg-[#E9F0FF] text-[#2A5BE9] font-bold text-xs sm:text-sm flex items-center gap-1.5 transition-colors border border-[#A5B4DE]/50"
            >
              <LocateFixed className="w-4 h-4 shrink-0" />
              <span className="truncate">
                {locationStatus === "granted" ? "Location Active" : "Use My Location"}
              </span>
            </button>

            <div className="flex lg:hidden bg-slate-100 p-1 rounded-xl shrink-0">
              <button
                type="button"
                onClick={() => setMobileView("list")}
                className={`min-h-[36px] px-3 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-all ${
                  mobileView === "list"
                    ? "bg-white text-[#2A5BE9] shadow-xs"
                    : "text-slate-600"
                }`}
              >
                <List className="w-4 h-4" />
                Shops
              </button>
              <button
                type="button"
                onClick={() => setMobileView("map")}
                className={`min-h-[36px] px-3 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-all ${
                  mobileView === "map"
                    ? "bg-white text-[#2A5BE9] shadow-xs"
                    : "text-slate-600"
                }`}
              >
                <MapIcon className="w-4 h-4" />
                Map
              </button>
            </div>
          </div>

          {/* Filter Chips */}
          <div className="flex gap-2 overflow-x-auto pb-1 no-scrollbar">
            {FILTERS.map((filter) => (
              <button
                key={filter}
                type="button"
                onClick={() => {
                  if (filter === "Nearest" && !userLocation && locationStatus !== "denied") {
                    handleUseMyLocation();
                  }
                  setActiveFilter(filter);
                }}
                className={`min-h-[40px] flex items-center gap-1.5 px-3.5 rounded-full text-xs font-bold whitespace-nowrap transition-all border shrink-0 ${
                  activeFilter === filter
                    ? "bg-[#2A5BE9] text-white border-[#2A5BE9] shadow-xs"
                    : "bg-white text-slate-600 border-slate-200 hover:bg-slate-50"
                }`}
              >
                {filter === "All" && <MapPin className="w-3.5 h-3.5" />}
                {filter === "Open Now" && (
                  <span
                    className={`w-2 h-2 rounded-full ${
                      activeFilter === filter ? "bg-white" : "bg-emerald-500"
                    }`}
                  />
                )}
                {filter}
              </button>
            ))}
          </div>
        </div>

        {/* Discovery Body (Hidden on mobile when Map tab is selected) */}
        <div
          id="directory"
          className={`flex-1 p-4 space-y-5 ${mobileView === "map" ? "hidden lg:block" : "block"}`}
        >
          {/* Primary Order Prints Hero Card */}
          <div
            id="order-prints"
            className="rounded-3xl bg-gradient-to-br from-[#2A5BE9] to-[#4B74E5] p-5 text-white shadow-lg shadow-[#2A5BE9]/20"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-xs font-bold uppercase tracking-wider text-white/80">
                  Ready to print?
                </p>
                <h2 className="text-lg sm:text-xl font-black mt-0.5 leading-snug">
                  Upload PDF &amp; skip the queue
                </h2>
                <p className="text-xs sm:text-sm text-white/85 mt-1">
                  Discover nearby print shops and choose the one that works best for you.
                </p>
              </div>
              <button
                type="button"
                onClick={handleFindNearestFromHome}
                disabled={isFindingNearest}
                aria-label="Find nearest print shop"
                title="Find nearest print shop"
                className="w-11 h-11 rounded-2xl bg-white/15 hover:bg-white/25 active:scale-95 flex items-center justify-center shrink-0 transition-all cursor-pointer disabled:opacity-75 disabled:cursor-wait focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/80"
              >
                <LocateFixed
                  className={`w-5 h-5 text-white ${isFindingNearest ? "animate-spin" : ""}`}
                />
              </button>
            </div>

            <div className="mt-4 flex flex-wrap gap-2.5">
              <button
                type="button"
                onClick={handleFindNearestFromHome}
                disabled={isFindingNearest}
                className="min-h-[44px] px-5 bg-white text-[#2A5BE9] hover:bg-[#E9F0FF] rounded-2xl font-bold text-sm inline-flex items-center gap-2 transition-colors shadow-sm disabled:opacity-75"
              >
                <Navigation className="w-4 h-4" />
                {isFindingNearest ? "Finding Nearby Shops…" : "Find Nearest Shop"}
                <ArrowRight className="w-4 h-4" />
              </button>
              <Link
                href="/customer/orders"
                className="min-h-[44px] px-4 bg-white/15 hover:bg-white/25 text-white rounded-2xl font-bold text-sm inline-flex items-center gap-1.5 transition-colors"
              >
                <History className="w-4 h-4" />
                My Orders
              </Link>
            </div>
          </div>

          {/* Recently Used Shops (if authenticated and has past orders) */}
          {recentShops.length > 0 && (
            <div>
              <div className="flex items-center justify-between mb-2.5">
                <h2 className="text-sm font-black text-slate-900 uppercase tracking-wider">
                  Recently Used Shops
                </h2>
                <Link
                  href="/customer/orders"
                  className="text-xs font-bold text-[#2A5BE9] hover:underline"
                >
                  Order History
                </Link>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-1 gap-2.5">
                {recentShops.map((rShop) => (
                  <div
                    key={rShop.id}
                    className="bg-white rounded-2xl p-3.5 border border-slate-200/80 shadow-xs flex items-center justify-between gap-3"
                  >
                    <Link
                      href={`/customer/shops/${rShop.id}`}
                      className="flex items-center gap-3 min-w-0 flex-1"
                    >
                      <div className="w-11 h-11 rounded-xl bg-[#E9F0FF] text-[#2A5BE9] flex items-center justify-center shrink-0 overflow-hidden relative">
                        {rShop.logo_url ? (
                          <Image src={rShop.logo_url} alt={rShop.name} fill className="object-cover" />
                        ) : (
                          <Store className="w-5 h-5" />
                        )}
                      </div>
                      <div className="min-w-0">
                        <p className="font-bold text-sm text-slate-900 truncate">{rShop.name}</p>
                        <p className="text-xs text-slate-500 truncate">
                          {rShop.address || "Tap to view shop"}
                        </p>
                      </div>
                    </Link>
                    <Link
                      href={`/customer/upload?shopId=${rShop.id}`}
                      className="min-h-[44px] px-3.5 rounded-xl bg-[#E9F0FF] hover:bg-[#d7e3ff] text-[#2A5BE9] font-bold text-xs flex items-center shrink-0 transition-colors"
                    >
                      Print Again
                    </Link>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Nearby Registered Shops Section */}
          <div>
            <div className="flex items-center justify-between mb-3">
              <h2 className="text-sm font-black text-slate-900 uppercase tracking-wider">
                {userLocation ? `Nearby Print Shops (${filteredShops.length})` : `Available Print Shops (${filteredShops.length})`}
              </h2>
              {filteredShops.length > 0 && (
                <button
                  type="button"
                  onClick={handleFindNearest}
                  className="text-xs font-bold text-[#2A5BE9] hover:underline"
                >
                  {userLocation ? "Highlight Nearest" : "Find Nearest"}
                </button>
              )}
            </div>

            {!userLocation && locationStatus === "denied" && (
              <div className="mb-3 rounded-2xl bg-blue-50/90 border border-blue-200/80 px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs text-slate-700">
                <span>Location off — showing all active shops. Search an area above or enable GPS.</span>
                <button type="button" onClick={handleUseMyLocation} className="font-bold text-[#2A5BE9] shrink-0">
                  Retry
                </button>
              </div>
            )}

            {loading ? (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-1 gap-3 animate-pulse">
                {[1, 2, 3].map((i) => (
                  <div key={i} className="h-36 bg-white rounded-3xl border border-slate-200/70" />
                ))}
              </div>
            ) : filteredShops.length === 0 ? (
              <div className="bg-white rounded-3xl p-6 border border-slate-200/80 text-center space-y-2">
                <Store className="w-8 h-8 text-slate-300 mx-auto" />
                <p className="text-sm font-bold text-slate-800">No print shops found in this area</p>
                <p className="text-xs text-slate-500">
                  Try clearing filters or searching another campus, neighborhood, or city.
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-1 gap-3.5">
                {filteredShops.map((shop) => {
                  const liveRating = ratingOverrides[shop.id];
                  const displayAvg = liveRating ? liveRating.ratingAvg : shop.rating;
                  const displayCount = liveRating ? liveRating.ratingCount : shop.ratingCount;

                  return (
                  <article
                    key={shop.id}
                    className={`bg-white rounded-3xl p-4 border transition-all shadow-xs ${
                      selectedShopId === shop.id
                        ? "border-[#2A5BE9] ring-2 ring-[#2A5BE9]/15"
                        : "border-slate-200/80 hover:border-[#A5B4DE]"
                    }`}
                  >
                    <div className="flex gap-3.5 items-start">
                      <Link
                        href={`/customer/shops/${shop.id}`}
                        className="relative w-20 h-20 rounded-2xl overflow-hidden bg-[#E9F0FF] shrink-0"
                      >
                        {shop.image ? (
                          <Image src={shop.image} alt={shop.name} fill className="object-cover" />
                        ) : (
                          <div className="w-full h-full flex items-center justify-center text-[#2A5BE9]">
                            <Printer className="w-7 h-7" />
                          </div>
                        )}
                      </Link>

                      <div className="flex-1 min-w-0">
                        <div className="flex items-start justify-between gap-2">
                          <Link
                            href={`/customer/shops/${shop.id}`}
                            className="font-bold text-base text-slate-900 hover:text-[#2A5BE9] truncate"
                          >
                            {shop.name}
                          </Link>
                          <span className="inline-flex items-center gap-1 bg-[#E9F0FF] px-2 py-0.5 rounded-lg shrink-0 text-xs font-bold text-slate-900">
                            <Star className="w-3 h-3 text-[#2A5BE9] fill-[#2A5BE9]" />
                            {displayAvg !== null ? (
                              <>
                                {displayAvg.toFixed(1)}
                                <span className="text-[10px] font-semibold text-slate-500">
                                  ({displayCount})
                                </span>
                              </>
                            ) : (
                              "New"
                            )}
                          </span>
                        </div>

                        {shop.address && (
                          <p className="text-xs text-slate-500 truncate mt-0.5">{shop.address}</p>
                        )}

                        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-500 font-medium mt-1">
                          <span className="inline-flex items-center gap-1">
                            <MapPin className="w-3.5 h-3.5 text-[#4B74E5]" />
                            {formatDistanceAway(shop.distanceMeters)}
                          </span>
                          {shop.startingPricePaise !== null && (
                            <span className="font-bold text-slate-900">
                              From ₹{(shop.startingPricePaise / 100).toFixed(2)}/pg
                            </span>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-2 mt-2">
                          {shop.isOpenNow !== null && (
                            <span
                              className={`px-2 py-0.5 rounded-full text-[11px] font-bold border ${
                                shop.isOpenNow
                                  ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                                  : "bg-rose-50 text-rose-700 border-rose-200"
                              }`}
                            >
                              {shop.isOpenNow ? "Open" : "Closed"}
                            </span>
                          )}
                          <span
                            className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold border ${getBadgeStyle(
                              shop.queueStatus
                            )}`}
                          >
                            {shop.queueStatus}
                          </span>
                          <span className="text-[11px] font-medium text-slate-500">
                            {shop.openUntil}
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="mt-3">
                      <ShopStarRater
                        shopId={shop.id}
                        shopName={shop.name}
                        initialRating={displayAvg}
                        initialCount={displayCount}
                        variant="inline"
                        onRated={(next) =>
                          setRatingOverrides((prev) => ({ ...prev, [shop.id]: next }))
                        }
                      />
                    </div>

                    <div className="mt-3 grid grid-cols-2 gap-2.5">
                      <Link
                        href={`/customer/shops/${shop.id}`}
                        className="min-h-[44px] px-3 rounded-2xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 font-bold text-xs sm:text-sm flex items-center justify-center transition-colors"
                      >
                        View Shop
                      </Link>
                      {shop.acceptingOrders ? (
                        <Link
                          href={`/customer/upload?shopId=${shop.id}`}
                          className="min-h-[44px] px-3 rounded-2xl bg-[#2A5BE9] hover:bg-[#1f4cd9] text-white font-bold text-xs sm:text-sm flex items-center justify-center gap-1.5 transition-colors shadow-sm shadow-[#2A5BE9]/20"
                        >
                          Order Prints
                          <ArrowRight className="w-4 h-4" />
                        </Link>
                      ) : (
                        <span
                          title={shop.unavailableReason || "Payment setup incomplete"}
                          className="min-h-[44px] px-3 rounded-2xl bg-slate-100 text-slate-500 font-bold text-xs flex items-center justify-center text-center cursor-not-allowed"
                        >
                          Setup Pending
                        </span>
                      )}
                    </div>
                  </article>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Map Canvas Container */}
      <div
        className={`relative w-full lg:flex-1 ${
          mobileView === "map"
            ? "block h-[calc(100dvh-285px)] min-h-[380px] lg:h-full"
            : "hidden lg:block lg:h-full"
        }`}
      >
        {/* Map Onboarding / Denied Fallback Banner */}
        {(locationStatus === "idle" || locationStatus === "denied") && (
          <div className="flex absolute top-3 left-3 right-16 lg:right-auto lg:top-5 lg:left-1/2 lg:-translate-x-1/2 z-20 bg-white/95 backdrop-blur-md rounded-2xl px-3.5 py-2.5 shadow-lg border border-slate-200 items-center justify-between gap-3 max-w-md">
            <div className="flex items-center gap-2 min-w-0">
              <MapPin className="w-4 h-4 text-[#2A5BE9] shrink-0" />
              <p className="text-[11px] sm:text-xs font-semibold text-slate-700 truncate">
                {locationStatus === "denied"
                  ? "GPS off — showing active shops."
                  : "Enable GPS or search an area to sort nearby shops."}
              </p>
            </div>
            <button
              type="button"
              onClick={handleUseMyLocation}
              className="min-h-[36px] px-3 bg-[#2A5BE9] text-white text-xs font-bold rounded-xl shrink-0 hover:bg-[#1f4cd9]"
            >
              Locate
            </button>
          </div>
        )}

        {(isDesktopViewport || mobileView === "map") && (
          <ShopMapCanvas
            viewState={viewState}
            onMove={(e) => setViewState(e.viewState)}
            onMapClick={() => setSelectedShopId(null)}
            userLocation={userLocation}
            shops={filteredShops}
            selectedShopId={selectedShopId}
            onMarkerClick={handleMarkerClick}
            getMarkerColor={getMarkerColor}
            onRecenter={handleRecenterMap}
            onFallbackToList={() => setMobileView("list")}
          />
        )}

        {!selectedShop && filteredShops.length > 0 && (
          <div className="pointer-events-none absolute inset-x-0 bottom-[calc(4.75rem+env(safe-area-inset-bottom))] sm:bottom-[calc(5rem+env(safe-area-inset-bottom))] lg:bottom-6 z-20 flex justify-center px-4">
            <motion.button
              type="button"
              initial={{ opacity: 0, scale: 0.9 }}
              animate={{ opacity: 1, scale: 1 }}
              whileTap={{ scale: 0.96 }}
              onClick={handleFindNearest}
              className="pointer-events-auto min-h-[48px] max-w-full bg-[#2A5BE9] hover:bg-[#1f4cd9] text-white rounded-full px-5 sm:px-6 flex items-center justify-center gap-2 font-bold text-sm shadow-xl shadow-[#2A5BE9]/30 transition-colors whitespace-nowrap"
            >
              <LocateFixed className="w-4 h-4 shrink-0" />
              <span>Find Nearest Shop</span>
            </motion.button>
          </div>
        )}

        <ShopInfoCard shop={selectedShop} onClose={() => setSelectedShopId(null)} />
      </div>
    </div>
  );
}
