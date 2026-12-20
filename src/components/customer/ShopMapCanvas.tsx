"use client";

import React from "react";
import Map, { Marker, ViewStateChangeEvent } from "react-map-gl/maplibre";
import { Printer } from "lucide-react";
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
}

export default function ShopMapCanvas({
  viewState,
  onMove,
  onMapClick,
  userLocation,
  shops,
  selectedShopId,
  onMarkerClick,
  getMarkerColor,
}: ShopMapCanvasProps) {
  return (
    <Map
      {...viewState}
      onMove={onMove}
      mapStyle="https://basemaps.cartocdn.com/gl/voyager-gl-style/style.json"
      style={{ width: "100%", height: "100%" }}
      onClick={onMapClick}
    >
      {userLocation &&
        shops.map((shop) => (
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
                <div className="flex items-center gap-1.5 font-bold text-slate-900 text-[11px]">
                  <span className={`w-2 h-2 rounded-full ${getMarkerColor(shop.queueStatus)}`} />
                  {shop.name}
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
          <div className="relative flex items-center justify-center w-20 h-20">
            <div className="absolute w-full h-full bg-[#2A5BE9]/20 rounded-full animate-ping" />
            <div className="absolute w-10 h-10 bg-[#2A5BE9]/20 rounded-full" />
            <div className="w-4 h-4 bg-[#2A5BE9] rounded-full border-2 border-white shadow-lg relative z-10" />
          </div>
        </Marker>
      )}
    </Map>
  );
}
