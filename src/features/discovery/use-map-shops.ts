"use client";

import { useEffect, useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createClient } from "@/lib/supabase/client";
import { metersToKilometers, resolveShopDistanceMeters } from "@/lib/shops/distance";

export type QueueStatus = "Quiet" | "Moderate" | "Busy" | "24/7";

export interface MapShop {
  id: string;
  name: string;
  address: string;
  image: string;
  latitude: number;
  longitude: number;
  rating: number | null;
  ratingCount: number;
  distanceMeters: number | null;
  distanceKm: number | null;
  estimatedWaitMins: number;
  queueStatus: QueueStatus;
  openUntil: string;
  isOpenNow: boolean | null;
  is247: boolean;
  startingPricePaise: number | null;
  services: string[];
  acceptingOrders: boolean;
  paymentReady: boolean;
  pricingReady: boolean;
  unavailableReason: string | null;
}

export function roundDiscoveryCoord(value?: number): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  return Number(value.toFixed(3));
}

export interface UseMapShopsOptions {
  lat?: number;
  lng?: number;
  q?: string;
  filter?: string;
  loadAllWhenNoLocation?: boolean;
  page?: number;
  limit?: number;
}

export function useMapShops(
  lat?: number,
  lng?: number,
  q?: string,
  filter?: string,
  options?: { loadAllWhenNoLocation?: boolean; page?: number; limit?: number }
) {
  const queryClient = useQueryClient();
  const roundedLat = roundDiscoveryCoord(lat);
  const roundedLng = roundDiscoveryCoord(lng);
  const loadAll = options?.loadAllWhenNoLocation !== false;
  const page = options?.page ?? 1;
  const limit = options?.limit ?? 50;

  const hasCoords = roundedLat !== undefined && roundedLng !== undefined;
  const enabled = hasCoords || loadAll;

  const queryKey = useMemo(
    () =>
      [
        "nearby-shops",
        roundedLat ?? null,
        roundedLng ?? null,
        q?.trim() || "",
        filter && filter !== "All" ? filter : "",
        page,
        limit,
      ] as const,
    [roundedLat, roundedLng, q, filter, page, limit]
  );

  const { data, isPending, isError, refetch } = useQuery<{
    shops: MapShop[];
    total: number;
  }>({
    queryKey,
    enabled,
    staleTime: 0,
    queryFn: async () => {
      const url = new URL("/api/shops/nearby", window.location.origin);
      if (roundedLat !== undefined && roundedLng !== undefined) {
        url.searchParams.set("lat", String(roundedLat));
        url.searchParams.set("lng", String(roundedLng));
        url.searchParams.set("radius", "25000");
      }
      url.searchParams.set("page", String(page));
      url.searchParams.set("limit", String(limit));
      if (q?.trim()) url.searchParams.set("q", q.trim());
      if (filter && filter !== "All") url.searchParams.set("filter", filter);

      const res = await fetch(url.toString(), { cache: "no-store" });
      if (!res.ok) throw new Error("Failed to fetch shops");
      const json = await res.json();
      const rawShops = json.shops || [];

      const mapped: MapShop[] = rawShops.map((d: any) => {
        const shopLat = Number(d.latitude) || 0;
        const shopLng = Number(d.longitude) || 0;
        const distanceMeters = resolveShopDistanceMeters(
          {
            latitude: shopLat,
            longitude: shopLng,
            distance_meters: typeof d.distance_meters === "number" ? d.distance_meters : null,
          },
          lat,
          lng
        );

        return {
          id: d.id,
          name: d.name,
          address: d.address || "",
          image: d.logo_url || "",
          latitude: shopLat,
          longitude: shopLng,
          rating: typeof d.rating === "number" ? d.rating : null,
          ratingCount: typeof d.rating_count === "number" ? d.rating_count : 0,
          distanceMeters,
          distanceKm: metersToKilometers(distanceMeters),
          estimatedWaitMins:
          d.crowd_level === "high" ? 25 : d.crowd_level === "medium" ? 12 : 5,
        queueStatus: (d.is_24_7
          ? "24/7"
          : d.crowd_level === "high"
            ? "Busy"
            : d.crowd_level === "medium"
              ? "Moderate"
              : "Quiet") as QueueStatus,
        openUntil: d.hours_label || "Hours not listed",
        isOpenNow: typeof d.is_open_now === "boolean" ? d.is_open_now : null,
        is247: Boolean(d.is_24_7),
        startingPricePaise:
          typeof d.starting_price_paise === "number" ? d.starting_price_paise : null,
        services: Array.isArray(d.services) ? d.services : [],
        acceptingOrders: d.accepting_orders !== false,
        paymentReady: d.payment_ready !== false,
        pricingReady: d.pricing_ready !== false,
        unavailableReason: d.unavailable_reason || null,
      };
      });

      return { shops: mapped, total: typeof json.total === "number" ? json.total : mapped.length };
    },
  });

  useEffect(() => {
    if (!enabled) return;
    const supabase = createClient();
    const channel = supabase
      .channel("public:shops")
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "shops" }, (payload) => {
        queryClient.setQueryData<{ shops: MapShop[]; total: number }>(queryKey, (prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            shops: prev.shops.map((s) =>
              s.id === payload.new.id
                ? {
                    ...s,
                    queueStatus:
                      payload.new.crowd_level === "high"
                        ? "Busy"
                        : payload.new.crowd_level === "medium"
                          ? "Moderate"
                          : "Quiet",
                    estimatedWaitMins:
                      payload.new.crowd_level === "high"
                        ? 25
                        : payload.new.crowd_level === "medium"
                          ? 12
                          : 5,
                  }
                : s
            ),
          };
        });
      })
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "shops" }, () => {
        queryClient.invalidateQueries({ queryKey: ["nearby-shops"] });
      })
      .on("postgres_changes", { event: "DELETE", schema: "public", table: "shops" }, () => {
        queryClient.invalidateQueries({ queryKey: ["nearby-shops"] });
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "shop_payment_settings" }, () => {
        queryClient.invalidateQueries({ queryKey: ["nearby-shops"] });
      })
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [enabled, queryClient, queryKey]);

  const loading = enabled ? isPending : false;
  return {
    shops: data?.shops ?? [],
    total: data?.total ?? 0,
    loading,
    error: isError,
    refetch,
  };
}
