"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import dynamic from "next/dynamic";
import Image from "next/image";
import Link from "next/link";
import {
  Search,
  MapPin,
  Printer,
  LocateFixed,
  List,
  Map as MapIcon,
  Clock,
  Star,
  ArrowRight,
  Store,
  RefreshCw,
  ChevronLeft,
  ChevronRight,
} from "lucide-react";
import { toast } from "sonner";
import { useMapShops, type MapShop } from "@/features/discovery/use-map-shops";
import { formatDistanceAway, isValidCoordinatePair } from "@/lib/shops/distance";
import ShopInfoCard from "./ShopInfoCard";
import ShopStarRater, { type RatingUpdateResult } from "./ShopStarRater";

const ShopMapCanvas = dynamic(() => import("./ShopMapCanvas"), {
  ssr: false,
  loading: () => (
    <div className="w-full h-full min-h-[380px] bg-slate-100 rounded-3xl flex flex-col items-center justify-center gap-2">
      <div className="w-8 h-8 rounded-full border-4 border-slate-200 border-t-[#2A5BE9] animate-spin" />
      <p className="text-xs font-semibold text-slate-500">Loading interactive map…</p>
    </div>
  ),
});

const FILTERS = ["All", "Open Now", "24/7", "Nearest", "Quiet"] as const;
const PAGE_LIMIT = 12;
const DEFAULT_VIEW_CENTER = { latitude: 11.0168, longitude: 76.9558, zoom: 12 };

export default function DiscoverShopsClient() {
  const [searchInput, setSearchInput] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [activeFilter, setActiveFilter] = useState<(typeof FILTERS)[number]>("All");
  const [page, setPage] = useState(1);
  const [viewMode, setViewMode] = useState<"list" | "map">("list");

  const [userLocation, setUserLocation] = useState<{ latitude: number; longitude: number } | null>(
    null
  );
  const [locationStatus, setLocationStatus] = useState<
    "idle" | "requesting" | "granted" | "denied" | "manual"
  >("idle");
  const [isGeocoding, setIsGeocoding] = useState(false);

  const [viewState, setViewState] = useState(DEFAULT_VIEW_CENTER);
  const [selectedShopId, setSelectedShopId] = useState<string | null>(null);
  const [ratingOverrides, setRatingOverrides] = useState<Record<string, RatingUpdateResult>>({});

  // Apply URL query parameters (e.g. ?filter=Nearest&lat=..&lng=.. or ?location=denied)
  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const filterParam = params.get("filter");
    if (filterParam) {
      const matchedFilter = FILTERS.find(
        (f) => f.toLowerCase() === filterParam.trim().toLowerCase()
      );
      if (matchedFilter) {
        setActiveFilter(matchedFilter);
      }
    }

    const latParam = Number(params.get("lat"));
    const lngParam = Number(params.get("lng"));
    if (isValidCoordinatePair(latParam, lngParam)) {
      setUserLocation({ latitude: latParam, longitude: lngParam });
      setViewState({ latitude: latParam, longitude: lngParam, zoom: 13 });
      setLocationStatus("granted");
    } else if (params.get("location") === "denied") {
      setLocationStatus("denied");
    }
  }, []);

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedQuery(searchInput.trim());
      setPage(1);
    }, 220);
    return () => clearTimeout(t);
  }, [searchInput]);

  const requestLocation = useCallback((silentIfNotGranted = false) => {
    if (typeof navigator === "undefined" || !("geolocation" in navigator)) {
      if (!silentIfNotGranted) toast.error("Geolocation is not supported on this browser.");
      return;
    }

    setLocationStatus("requesting");
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const coords = {
          latitude: pos.coords.latitude,
          longitude: pos.coords.longitude,
        };
        setUserLocation(coords);
        setViewState({ ...coords, zoom: 13 });
        setLocationStatus("granted");
        if (!silentIfNotGranted) toast.success("Location updated");
      },
      () => {
        setLocationStatus("denied");
        if (!silentIfNotGranted) {
          toast.error("Location permission denied. Browse all shops or search your city/area.");
        }
      },
      { enableHighAccuracy: false, timeout: 8000, maximumAge: 60000 }
    );
  }, []);

  // Automatically fetch coordinates only if browser permission was already granted
  useEffect(() => {
    if (typeof navigator !== "undefined" && navigator.permissions?.query) {
      navigator.permissions
        .query({ name: "geolocation" })
        .then((res) => {
          if (res.state === "granted") {
            requestLocation(true);
          } else if (res.state === "denied") {
            setLocationStatus("denied");
          }
        })
        .catch(() => {});
    }
  }, [requestLocation]);

  const { shops, total, loading, error, refetch } = useMapShops(
    userLocation?.latitude,
    userLocation?.longitude,
    debouncedQuery,
    activeFilter,
    { loadAllWhenNoLocation: true, page, limit: PAGE_LIMIT }
  );

  // Center map on the first shop with valid coordinates if GPS isn't active yet
  useEffect(() => {
    if (userLocation || shops.length === 0) return;
    const mappable = shops.find((s) => s.latitude !== 0 && s.longitude !== 0);
    if (mappable) {
      setViewState((prev) => ({
        ...prev,
        latitude: mappable.latitude,
        longitude: mappable.longitude,
        zoom: 12,
      }));
    }
  }, [shops, userLocation]);

  const handleManualAreaLookup = async () => {
    const q = searchInput.trim();
    if (!q) return;
    setIsGeocoding(true);
    try {
      const res = await fetch(
        `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(q)}&format=json&limit=1`
      );
      const data = await res.json();
      if (Array.isArray(data) && data.length > 0) {
        const lat = parseFloat(data[0].lat);
        const lon = parseFloat(data[0].lon);
        setUserLocation({ latitude: lat, longitude: lon });
        setViewState({ latitude: lat, longitude: lon, zoom: 13 });
        setLocationStatus("manual");
        setSearchInput("");
        setDebouncedQuery("");
        setPage(1);
        toast.success(`Showing shops near ${q}`);
      } else {
        toast.info("Showing text matches across all active shops.");
      }
    } catch {
      toast.error("Area lookup unavailable; showing matching shops by name/address.");
    } finally {
      setIsGeocoding(false);
    }
  };

  const handleSelectFilter = (filter: (typeof FILTERS)[number]) => {
    if (filter === "Nearest" && !userLocation && locationStatus !== "denied") {
      requestLocation(false);
    }
    setActiveFilter(filter);
    setPage(1);
  };

  const handleRecenterMap = () => {
    if (userLocation) {
      setViewState({ latitude: userLocation.latitude, longitude: userLocation.longitude, zoom: 14 });
      return;
    }
    const mappable = shops.find((s) => s.latitude !== 0 && s.longitude !== 0);
    if (mappable) {
      setViewState({ latitude: mappable.latitude, longitude: mappable.longitude, zoom: 13 });
    }
    requestLocation(false);
  };

  const selectedShop = useMemo(
    () => shops.find((s) => s.id === selectedShopId) || null,
    [shops, selectedShopId]
  );

  const totalPages = Math.max(1, Math.ceil(total / PAGE_LIMIT));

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

  return (
    <div className="min-h-full bg-[#F8FAFC] flex flex-col">
      {/* Sticky Header + Search + Filters */}
      <header className="sticky top-0 z-20 bg-white/95 backdrop-blur-md border-b border-slate-200/80 px-4 sm:px-6 pt-4 pb-3 space-y-3">
        <div className="max-w-5xl mx-auto space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <h1 className="text-xl sm:text-2xl font-black text-slate-900 tracking-tight truncate">
                Print Shops
              </h1>
              <p className="text-xs text-slate-500 font-medium">
                {loading
                  ? "Loading verified shops…"
                  : `${total} eligible ${total === 1 ? "shop" : "shops"} ready for printing`}
              </p>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => requestLocation(false)}
                aria-label="Refresh GPS location"
                className="min-h-[44px] px-3 rounded-xl bg-[#E9F0FF]/80 hover:bg-[#E9F0FF] text-[#2A5BE9] text-xs font-bold inline-flex items-center gap-1.5 border border-[#A5B4DE]/50 transition-colors"
              >
                <LocateFixed className="w-4 h-4 shrink-0" />
                <span className="hidden xs:inline sm:inline">
                  {locationStatus === "granted" ? "Refresh GPS" : "Locate Me"}
                </span>
              </button>

              <div className="flex bg-slate-100 p-1 rounded-xl shrink-0">
                <button
                  type="button"
                  onClick={() => setViewMode("list")}
                  className={`min-h-[36px] px-3 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 transition-all ${
                    viewMode === "list"
                      ? "bg-white text-[#2A5BE9] shadow-xs"
                      : "text-slate-600"
                  }`}
                >
                  <List className="w-4 h-4" />
                  List
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode("map")}
                  className={`min-h-[36px] px-3 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 transition-all ${
                    viewMode === "map"
                      ? "bg-white text-[#2A5BE9] shadow-xs"
                      : "text-slate-600"
                  }`}
                >
                  <MapIcon className="w-4 h-4" />
                  Map
                </button>
              </div>
            </div>
          </div>

          {/* Search Input */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleManualAreaLookup();
            }}
            className="flex items-center gap-2"
          >
            <div className="relative flex-1 min-w-0">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                id="discover-shops-search"
                name="q"
                type="search"
                aria-label="Search shop name, city, area, or campus"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Search shop name, city, area, or campus..."
                className="w-full min-h-[44px] pl-10 pr-3 py-2 bg-slate-50 border border-slate-200 rounded-2xl text-sm text-slate-900 placeholder-slate-400 focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#2A5BE9]/20 focus:border-[#2A5BE9]"
              />
            </div>
            {searchInput.trim() && (
              <button
                type="submit"
                disabled={isGeocoding}
                className="min-h-[44px] px-3.5 bg-[#2A5BE9] hover:bg-[#1f4cd9] text-white text-xs sm:text-sm font-bold rounded-2xl shrink-0 transition-colors disabled:opacity-50"
              >
                {isGeocoding ? "Searching…" : "Near Area"}
              </button>
            )}
          </form>

          {/* Horizontal Filter Chips */}
          <div className="flex gap-2 overflow-x-auto pb-1 no-scrollbar">
            {FILTERS.map((filter) => (
              <button
                key={filter}
                type="button"
                onClick={() => handleSelectFilter(filter)}
                className={`min-h-[40px] px-3.5 rounded-full text-xs font-bold whitespace-nowrap border inline-flex items-center gap-1.5 shrink-0 transition-all ${
                  activeFilter === filter
                    ? "bg-[#2A5BE9] text-white border-[#2A5BE9] shadow-xs"
                    : "bg-white text-slate-600 border-slate-200 hover:bg-slate-50"
                }`}
              >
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
      </header>

      {/* Main Content */}
      <div className="flex-1 max-w-5xl w-full mx-auto px-4 sm:px-6 py-4 space-y-4">
        {/* Location Status Helper Banner (never blocks shop listing) */}
        {locationStatus === "denied" && (
          <div className="rounded-2xl bg-blue-50/90 border border-blue-200/80 px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs sm:text-sm text-slate-700">
            <span>
              Location permission is off — showing all active shops. Search a city/campus above to sort by distance.
            </span>
            <button
              type="button"
              onClick={() => requestLocation(false)}
              className="font-bold text-[#2A5BE9] hover:underline shrink-0"
            >
              Try GPS again
            </button>
          </div>
        )}

        {viewMode === "map" ? (
          <div className="relative w-full h-[calc(100dvh-305px)] min-h-[380px] rounded-3xl overflow-hidden border border-slate-200 shadow-sm bg-slate-100">
            <ShopMapCanvas
              viewState={viewState}
              onMove={(e) => setViewState(e.viewState)}
              onMapClick={() => setSelectedShopId(null)}
              userLocation={userLocation}
              shops={shops}
              selectedShopId={selectedShopId}
              onMarkerClick={(e, shop) => {
                e.originalEvent?.stopPropagation?.();
                setSelectedShopId(shop.id);
              }}
              getMarkerColor={getMarkerColor}
              onRecenter={handleRecenterMap}
              onFallbackToList={() => setViewMode("list")}
            />
            <ShopInfoCard shop={selectedShop} onClose={() => setSelectedShopId(null)} />
          </div>
        ) : error ? (
          <div className="bg-white rounded-3xl p-8 border border-red-100 text-center space-y-3">
            <p className="text-sm font-bold text-slate-800">Could not load print shops right now.</p>
            <button
              type="button"
              onClick={() => refetch()}
              className="min-h-[44px] px-5 rounded-2xl bg-[#2A5BE9] text-white text-sm font-bold inline-flex items-center gap-2"
            >
              <RefreshCw className="w-4 h-4" />
              Retry
            </button>
          </div>
        ) : loading ? (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 animate-pulse">
            {[1, 2, 3, 4].map((i) => (
              <div key={i} className="h-48 bg-white rounded-3xl border border-slate-200/80" />
            ))}
          </div>
        ) : shops.length === 0 ? (
          <div className="bg-white rounded-3xl p-8 border border-slate-200/80 text-center space-y-3">
            <Store className="w-10 h-10 text-slate-300 mx-auto" />
            <h2 className="text-base font-bold text-slate-900">No matching print shops found</h2>
            <p className="text-xs sm:text-sm text-slate-500 max-w-md mx-auto">
              {activeFilter !== "All"
                ? `No active shops currently match "${activeFilter}". Try switching back to All shops.`
                : "Try searching another shop name, city, or neighborhood."}
            </p>
            {(activeFilter !== "All" || debouncedQuery) && (
              <button
                type="button"
                onClick={() => {
                  setActiveFilter("All");
                  setSearchInput("");
                  setDebouncedQuery("");
                  setPage(1);
                }}
                className="min-h-[44px] px-5 rounded-2xl bg-[#E9F0FF] text-[#2A5BE9] text-sm font-bold inline-flex items-center justify-center"
              >
                Show All Shops
              </button>
            )}
          </div>
        ) : (
          <>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {shops.map((shop: MapShop) => {
                const liveRating = ratingOverrides[shop.id];
                const displayAvg = liveRating ? liveRating.ratingAvg : shop.rating;
                const displayCount = liveRating ? liveRating.ratingCount : shop.ratingCount;

                return (
                <article
                  key={shop.id}
                  className="bg-white rounded-3xl p-4 sm:p-5 border border-slate-200/80 shadow-xs hover:border-[#A5B4DE] transition-all flex flex-col justify-between gap-4"
                >
                  <div className="space-y-3">
                    <div className="flex gap-3.5 items-start">
                      <Link
                        href={`/customer/shops/${shop.id}`}
                        className="relative w-16 h-16 sm:w-20 sm:h-20 rounded-2xl overflow-hidden bg-[#E9F0FF] shrink-0"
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

                        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-600 font-medium mt-1.5">
                          <span className="inline-flex items-center gap-1">
                            <MapPin className="w-3.5 h-3.5 text-[#4B74E5]" />
                            {formatDistanceAway(shop.distanceMeters)}
                          </span>
                          <span className="inline-flex items-center gap-1">
                            <Clock className="w-3.5 h-3.5 text-slate-400" />
                            ~{shop.estimatedWaitMins} min
                          </span>
                          {shop.startingPricePaise !== null && (
                            <span className="font-bold text-slate-900">
                              From ₹{(shop.startingPricePaise / 100).toFixed(2)}/pg
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Open/Closed + Crowd Status + Service Chips */}
                    <div className="flex flex-wrap items-center gap-1.5">
                      {shop.isOpenNow !== null && (
                        <span
                          className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold border ${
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
                      <span className="text-[11px] font-medium text-slate-500 truncate">
                        {shop.openUntil}
                      </span>
                    </div>

                    {shop.services.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {shop.services.slice(0, 5).map((service) => (
                          <span
                            key={service}
                            className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 text-[11px] font-semibold"
                          >
                            {service}
                          </span>
                        ))}
                        {shop.services.length > 5 && (
                          <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-500 text-[11px] font-semibold">
                            +{shop.services.length - 5} more
                          </span>
                        )}
                      </div>
                    )}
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

                  <div className="grid grid-cols-2 gap-2.5 pt-1">
                    <Link
                      href={`/customer/shops/${shop.id}`}
                      className="min-h-[44px] px-3 rounded-2xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 font-bold text-xs sm:text-sm flex items-center justify-center transition-colors"
                    >
                      View Shop
                    </Link>
                    <Link
                      href={`/customer/upload?shopId=${shop.id}`}
                      className="min-h-[44px] px-3 rounded-2xl bg-[#2A5BE9] hover:bg-[#1f4cd9] text-white font-bold text-xs sm:text-sm flex items-center justify-center gap-1.5 transition-colors shadow-sm shadow-[#2A5BE9]/20"
                    >
                      Order Prints
                      <ArrowRight className="w-4 h-4" />
                    </Link>
                  </div>
                </article>
                );
              })}
            </div>

            {totalPages > 1 && (
              <div className="flex items-center justify-between pt-2">
                <span className="text-xs font-medium text-slate-500">
                  Page {page} of {totalPages}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={page <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    className="min-h-[44px] px-3.5 rounded-xl bg-white border border-slate-200 text-xs font-bold text-slate-700 disabled:opacity-40 inline-flex items-center gap-1"
                  >
                    <ChevronLeft className="w-4 h-4" /> Prev
                  </button>
                  <button
                    type="button"
                    disabled={page >= totalPages}
                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                    className="min-h-[44px] px-3.5 rounded-xl bg-white border border-slate-200 text-xs font-bold text-slate-700 disabled:opacity-40 inline-flex items-center gap-1"
                  >
                    Next <ChevronRight className="w-4 h-4" />
                  </button>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
