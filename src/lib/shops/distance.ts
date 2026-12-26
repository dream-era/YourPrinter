const EARTH_RADIUS_METERS = 6371000;

/**
 * Returns true when (lat, lng) is a finite, in-range geographic coordinate pair
 * and is not the sentinel (0, 0) placeholder.
 */
export function isValidCoordinatePair(
  lat: number | null | undefined,
  lng: number | null | undefined
): boolean {
  if (typeof lat !== "number" || typeof lng !== "number") return false;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return false;
  if (lat === 0 && lng === 0) return false;
  return true;
}

/**
 * Computes the great-circle distance in meters between two coordinate pairs
 * using the Haversine formula. Returns null if either coordinate pair is invalid.
 */
export function distanceBetweenMeters(
  lat1: number | null | undefined,
  lng1: number | null | undefined,
  lat2: number | null | undefined,
  lng2: number | null | undefined
): number | null {
  if (!isValidCoordinatePair(lat1, lng1) || !isValidCoordinatePair(lat2, lng2)) {
    return null;
  }

  const phi1 = ((lat1 as number) * Math.PI) / 180;
  const phi2 = ((lat2 as number) * Math.PI) / 180;
  const dLat = (((lat2 as number) - (lat1 as number)) * Math.PI) / 180;
  const dLng = (((lng2 as number) - (lng1 as number)) * Math.PI) / 180;

  const sinDLat = Math.sin(dLat / 2);
  const sinDLng = Math.sin(dLng / 2);
  const a = sinDLat * sinDLat + Math.cos(phi1) * Math.cos(phi2) * sinDLng * sinDLng;
  const clampedA = Math.min(1, Math.max(0, a));
  const c = 2 * Math.atan2(Math.sqrt(clampedA), Math.sqrt(1 - clampedA));

  return Math.round(EARTH_RADIUS_METERS * c);
}

/**
 * Formats a distance in meters for student-facing UI:
 * - < 1000 m  -> "250 m away"
 * - >= 1000 m -> "1.2 km away"
 * - null/invalid -> "Distance unavailable"
 */
export function formatDistanceAway(distanceMeters: number | null | undefined): string {
  if (
    typeof distanceMeters !== "number" ||
    !Number.isFinite(distanceMeters) ||
    distanceMeters < 0
  ) {
    return "Distance unavailable";
  }

  const roundedMeters = Math.round(distanceMeters);
  if (roundedMeters < 1000) {
    return `${roundedMeters} m away`;
  }

  return `${(roundedMeters / 1000).toFixed(1)} km away`;
}

/**
 * Converts meters to a 1-decimal kilometer value (or null when unavailable).
 */
export function metersToKilometers(distanceMeters: number | null | undefined): number | null {
  if (
    typeof distanceMeters !== "number" ||
    !Number.isFinite(distanceMeters) ||
    distanceMeters < 0
  ) {
    return null;
  }
  return Number((distanceMeters / 1000).toFixed(1));
}

export interface DistanceSortableShop {
  latitude?: number | null;
  longitude?: number | null;
  distanceMeters?: number | null;
  distance_meters?: number | null;
}

/**
 * Resolves a shop's distance in meters from user coordinates when both are valid,
 * otherwise falls back to any valid precomputed distance on the shop object.
 */
export function resolveShopDistanceMeters(
  shop: DistanceSortableShop,
  userLat?: number | null,
  userLng?: number | null
): number | null {
  const computed = distanceBetweenMeters(userLat, userLng, shop.latitude, shop.longitude);
  if (computed !== null) {
    return computed;
  }

  const precomputed =
    typeof shop.distanceMeters === "number"
      ? shop.distanceMeters
      : typeof shop.distance_meters === "number"
        ? shop.distance_meters
        : null;

  if (typeof precomputed === "number" && Number.isFinite(precomputed) && precomputed >= 0) {
    return Math.round(precomputed);
  }

  return null;
}

/**
 * Returns a new array sorted by distance ascending (closest shop first).
 * Shops without valid coordinates/distances are placed at the end.
 */
export function sortShopsByNearest<T extends DistanceSortableShop>(
  shops: readonly T[],
  userLat?: number | null,
  userLng?: number | null
): T[] {
  return [...shops].sort((a, b) => {
    const da = resolveShopDistanceMeters(a, userLat, userLng);
    const db = resolveShopDistanceMeters(b, userLat, userLng);
    const valA = da !== null ? da : Number.MAX_SAFE_INTEGER;
    const valB = db !== null ? db : Number.MAX_SAFE_INTEGER;
    return valA - valB;
  });
}
