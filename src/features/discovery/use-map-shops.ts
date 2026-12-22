"use client";

import { useEffect, useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createClient } from "@/lib/supabase/client";

export type QueueStatus = "Quiet" | "Moderate" | "Busy" | "24/7";

export interface MapShop {
  id: string;
  name: string;
  image: string;
  latitude: number;
  longitude: number;
  rating: number;
  distanceKm: number;
  estimatedWaitMins: number;
  queueStatus: QueueStatus;
  openUntil: string;
  acceptingOrders: boolean;
  paymentReady: boolean;
  pricingReady: boolean;
  unavailableReason: string | null;
}

export function roundDiscoveryCoord(value?: number): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  return Number(value.toFixed(3));
}

export function useMapShops(lat?: number, lng?: number, q?: string, filter?: string) {
  const queryClient = useQueryClient();
  const roundedLat = roundDiscoveryCoord(lat);
  const roundedLng = roundDiscoveryCoord(lng);

  const queryKey = useMemo(
    () =>
      [
        "nearby-shops",
        roundedLat ?? null,
        roundedLng ?? null,
        q?.trim() || "",
        filter && filter !== "All" ? filter : "",
      ] as const,
    [roundedLat, roundedLng, q, filter]
  );

  const { data: shops = [], isPending } = useQuery<MapShop[]>({
    queryKey,
    enabled: roundedLat !== undefined && roundedLng !== undefined,
    staleTime: 20_000,
    queryFn: async () => {
      if (roundedLat === undefined || roundedLng === undefined) return [];
      const url = new URL("/api/shops/nearby", window.location.origin);
      url.searchParams.set("lat", String(roundedLat));
      url.searchParams.set("lng", String(roundedLng));
      url.searchParams.set("radius", "10000");
      if (q) url.searchParams.set("q", q);
      if (filter && filter !== "All") url.searchParams.set("filter", filter);

      const res = await fetch(url.toString());
      if (!res.ok) throw new Error("Failed to fetch shops");
      const { shops: nearbyShops } = await res.json();
      if (!nearbyShops || nearbyShops.length === 0) return [];

      return nearbyShops.map((d: any) => ({
        id: d.id,
        name: d.name,
        image: d.logo_url || "",
        latitude: d.latitude,
        longitude: d.longitude,
        rating: d.rating || 4.5,
        distanceKm: parseFloat((d.distance_meters / 1000).toFixed(1)) || 1.0,
        estimatedWaitMins: d.crowd_level === "high" ? 25 : d.crowd_level === "medium" ? 12 : 5,
        queueStatus: (d.crowd_level === "high"
          ? "Busy"
          : d.crowd_level === "medium"
            ? "Moderate"
            : "Quiet") as QueueStatus,
        openUntil: "10 PM",
        acceptingOrders: d.accepting_orders !== false,
        paymentReady: d.payment_ready !== false,
        pricingReady: d.pricing_ready !== false,
        unavailableReason: d.unavailable_reason || null,
      }));
    },
  });

  useEffect(() => {
    if (roundedLat === undefined || roundedLng === undefined) return;
    const supabase = createClient();
    const channel = supabase
      .channel("public:shops")
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "shops" }, (payload) => {
        queryClient.setQueryData<MapShop[]>(queryKey, (prev) => {
          if (!prev) return prev;
          return prev.map((s) =>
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
          );
        });
      })
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [queryClient, roundedLat, roundedLng, queryKey]);

  const loading = roundedLat !== undefined && roundedLng !== undefined ? isPending : false;
  return { shops, loading };
}
