"use client";

import React, { useEffect, useRef, useState } from "react";
import Map, {
  Marker,
  NavigationControl,
  type MapRef,
  type ViewStateChangeEvent,
} from "react-map-gl/maplibre";
import { AlertTriangle, LocateFixed, Printer, RefreshCw } from "lucide-react";
import "maplibre-gl/dist/maplibre-gl.css";
import type { MapShop } from "@/features/discovery/use-map-shops";

interface ShopMapCanvasProps {
  viewState: { latitude: number; longitude: number; zoom: number };
  onMove: (evt: ViewStateChangeEvent) => void;
  onMapClick: () => void;
  userLocation: { latitude: number; longitude: number } | null;
  shops: MapShop[];
  selectedShopId: string | null;
  onMarkerClick: (e: any, shop: MapShop) => void;
  getMarkerColor: (status: string) => string;
  onRecenter?: () => void;
  onFallbackToList?: () => void;
}

const MAP_STYLE_URL = "https://basemaps.cartocdn.com/gl/voyager-gl-style/style.json";

export default function ShopMapCanvas({
  viewState,
  onMove,
  onMapClick,
  userLocation,
  shops,
  selectedShopId,
  onMarkerClick,
  getMarkerColor,
  onRecenter,
  onFallbackToList,
}: ShopMapCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MapRef | null>(null);
  const [mapLoaded, setMapLoaded] = useState(false);
  const [tileError, setTileError] = useState<string | null>(null);
  const [retryKey, setRetryKey] = useState(0);

  // Trigger map.resize() whenever container dimensions change (critical for mobile tabs & orientation change)
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const triggerResize = () => {
      try {
        mapRef.current?.resize();
      } catch {
        // Ignore if map instance is tearing down
      }
    };

    const rafId = requestAnimationFrame(triggerResize);
    const timeoutId = setTimeout(triggerResize, 180);

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(() => {
        triggerResize();
      });
      observer.observe(el);
    }

    return () => {
      cancelAnimationFrame(rafId);
      clearTimeout(timeoutId);
      observer?.disconnect();
    };
  }, [mapLoaded, retryKey]);

  const mappableShops = shops.filter(
    (s) =>
      Number.isFinite(s.latitude) &&
      Number.isFinite(s.longitude) &&
      (s.latitude !== 0 || s.longitude !== 0)
  );

  const handleRetry = () => {
    setTileError(null);
    setMapLoaded(false);
    setRetryKey((k) => k + 1);
  };

  return (
    <div
      ref={containerRef}
      className="relative w-full h-full min-h-[380px] bg-slate-100 overflow-hidden touch-none"
    >
      {!tileError && (
        <Map
          key={retryKey}
          ref={mapRef}
          {...viewState}
          onMove={onMove}
          mapStyle={MAP_STYLE_URL}
          style={{ width: "100%", height: "100%" }}
          onClick={onMapClick}
          onLoad={() => {
            setMapLoaded(true);
            setTileError(null);
            requestAnimationFrame(() => mapRef.current?.resize());
          }}
          onError={(evt) => {
            if (!mapLoaded) {
              setTileError(evt?.error?.message || "Unable to load map tiles.");
            }
          }}
          attributionControl={{ compact: true }}
        >
          <NavigationControl position="top-right" showCompass={false} />

          {mappableShops.map((shop) => (
            <Marker
              key={shop.id}
              latitude={shop.latitude}
              longitude={shop.longitude}
              anchor="bottom"
              onClick={(e) => onMarkerClick(e, shop)}
            >
              <div
                className={`relative flex flex-col items-center cursor-pointer transition-transform hover:scale-110 ${
                  selectedShopId === shop.id ? "scale-110 z-20" : "z-10"
                }`}
              >
                <div className="bg-white px-2.5 py-1 rounded-xl shadow-lg mb-1 flex flex-col items-center border border-slate-100">
                  <div className="flex items-center gap-1.5 font-bold text-slate-900 text-[11px] max-w-[140px] truncate">
                    <span className={`w-2 h-2 rounded-full shrink-0 ${getMarkerColor(shop.queueStatus)}`} />
                    <span className="truncate">{shop.name}</span>
                  </div>
                  <div className="text-[10px] text-slate-500 font-medium">
                    {shop.queueStatus} · {shop.estimatedWaitMins}m wait
                  </div>
                </div>

                <div
                  className={`w-10 h-10 rounded-full text-white flex items-center justify-center shadow-lg border-2 border-white ${getMarkerColor(
                    shop.queueStatus
                  )}`}
                >
                  <Printer className="w-5 h-5" />
                </div>
                <div
                  className={`w-3 h-3 rotate-45 -mt-2 border-b-2 border-r-2 border-white ${getMarkerColor(
                    shop.queueStatus
                  )}`}
                />
              </div>
            </Marker>
          ))}

          {userLocation && (
            <Marker latitude={userLocation.latitude} longitude={userLocation.longitude} anchor="center">
              <div className="relative flex items-center justify-center w-20 h-20 pointer-events-none">
                <div className="absolute w-full h-full bg-[#2A5BE9]/20 rounded-full animate-ping" />
                <div className="absolute w-10 h-10 bg-[#2A5BE9]/20 rounded-full" />
                <div className="w-4 h-4 bg-[#2A5BE9] rounded-full border-2 border-white shadow-lg relative z-10" />
              </div>
            </Marker>
          )}
        </Map>
      )}

      {/* Loading Tiles Pill */}
      {!mapLoaded && !tileError && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-slate-100/80 z-20">
          <div className="bg-white/95 backdrop-blur-sm px-4 py-2.5 rounded-2xl shadow-md border border-slate-200 flex items-center gap-2.5">
            <div className="w-4 h-4 rounded-full border-2 border-slate-200 border-t-[#2A5BE9] animate-spin" />
            <span className="text-xs font-bold text-slate-700">Loading map tiles…</span>
          </div>
        </div>
      )}

      {/* Tile Error Fallback */}
      {tileError && (
        <div className="absolute inset-0 flex items-center justify-center p-6 bg-slate-50 z-30">
          <div className="max-w-sm w-full bg-white rounded-3xl p-6 border border-slate-200 shadow-sm text-center space-y-3">
            <div className="w-12 h-12 rounded-2xl bg-amber-50 text-amber-600 flex items-center justify-center mx-auto">
              <AlertTriangle className="w-6 h-6" />
            </div>
            <h3 className="text-base font-bold text-slate-900">Map failed to load</h3>
            <p className="text-xs text-slate-500">
              Map tiles could not be downloaded on this connection. You can retry or switch to the Shops list.
            </p>
            <div className="flex flex-wrap gap-2 justify-center pt-1">
              <button
                type="button"
                onClick={handleRetry}
                className="min-h-[44px] px-4 rounded-2xl bg-[#2A5BE9] text-white text-xs font-bold inline-flex items-center gap-1.5"
              >
                <RefreshCw className="w-4 h-4" />
                Retry Map
              </button>
              {onFallbackToList && (
                <button
                  type="button"
                  onClick={onFallbackToList}
                  className="min-h-[44px] px-4 rounded-2xl bg-slate-100 text-slate-700 text-xs font-bold"
                >
                  Open Shops List
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Recenter Map Control */}
      {onRecenter && !tileError && (
        <button
          type="button"
          onClick={onRecenter}
          aria-label="Recenter map"
          className="absolute top-24 right-2.5 z-20 min-w-[44px] min-h-[44px] bg-white hover:bg-slate-50 text-[#2A5BE9] rounded-xl shadow-md border border-slate-200 flex items-center justify-center transition-colors"
          title="Recenter map"
        >
          <LocateFixed className="w-5 h-5" />
        </button>
      )}
    </div>
  );
}
