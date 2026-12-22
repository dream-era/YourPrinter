"use client";

import React, { useEffect, useState } from "react";
import { Star } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

export interface RatingUpdateResult {
  ratingAvg: number | null;
  ratingCount: number;
  userStars: number | null;
}

interface ShopStarRaterProps {
  shopId: string;
  shopName?: string;
  initialRating?: number | null;
  initialCount?: number;
  variant?: "inline" | "card";
  onRated?: (next: RatingUpdateResult) => void;
}

export default function ShopStarRater({
  shopId,
  shopName,
  initialRating = null,
  initialCount = 0,
  variant = "inline",
  onRated,
}: ShopStarRaterProps) {
  const queryClient = useQueryClient();
  const [userStars, setUserStars] = useState<number | null>(null);
  const [ratingAvg, setRatingAvg] = useState<number | null>(initialRating);
  const [ratingCount, setRatingCount] = useState<number>(initialCount);
  const [hoveredStar, setHoveredStar] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setRatingAvg(initialRating);
    setRatingCount(initialCount);
  }, [initialRating, initialCount]);

  useEffect(() => {
    if (variant !== "card") return;
    let active = true;
    fetch(`/api/shops/${shopId}/rating`, { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!active || !data) return;
        setUserStars(typeof data.userStars === "number" ? data.userStars : null);
        setRatingAvg(typeof data.ratingAvg === "number" ? data.ratingAvg : null);
        setRatingCount(typeof data.ratingCount === "number" ? data.ratingCount : 0);
        onRated?.({
          ratingAvg: typeof data.ratingAvg === "number" ? data.ratingAvg : null,
          ratingCount: typeof data.ratingCount === "number" ? data.ratingCount : 0,
          userStars: typeof data.userStars === "number" ? data.userStars : null,
        });
      })
      .catch(() => {});

    return () => {
      active = false;
    };
  }, [shopId, variant]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleGiveStar = async (stars: number) => {
    if (saving) return;

    // Clicking the same star again removes the rating cleanly (optional toggle)
    if (userStars === stars) {
      await handleRemoveStar();
      return;
    }

    const prevStars = userStars;
    setUserStars(stars);
    setSaving(true);

    try {
      const res = await fetch(`/api/shops/${shopId}/rating`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ stars }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setUserStars(prevStars);
        toast.error(data.error || "Could not save your rating");
        return;
      }

      const next: RatingUpdateResult = {
        ratingAvg: typeof data.ratingAvg === "number" ? data.ratingAvg : stars,
        ratingCount: typeof data.ratingCount === "number" ? data.ratingCount : Math.max(1, ratingCount),
        userStars: typeof data.userStars === "number" ? data.userStars : stars,
      };
      setRatingAvg(next.ratingAvg);
      setRatingCount(next.ratingCount);
      setUserStars(next.userStars);
      onRated?.(next);
      queryClient.invalidateQueries({ queryKey: ["nearby-shops"] });
      queryClient.invalidateQueries({ queryKey: ["shop-details", shopId] });

      toast.success(
        `Thanks! You gave ${shopName || "this shop"} ${stars} ${stars === 1 ? "star" : "stars"}.`
      );
    } catch {
      setUserStars(prevStars);
      toast.error("Network error while saving stars");
    } finally {
      setSaving(false);
    }
  };

  const handleRemoveStar = async () => {
    if (saving) return;
    const prevStars = userStars;
    setUserStars(null);
    setSaving(true);

    try {
      const res = await fetch(`/api/shops/${shopId}/rating`, { method: "DELETE" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setUserStars(prevStars);
        toast.error(data.error || "Could not remove rating");
        return;
      }
      const next: RatingUpdateResult = {
        ratingAvg: typeof data.ratingAvg === "number" ? data.ratingAvg : null,
        ratingCount: typeof data.ratingCount === "number" ? data.ratingCount : 0,
        userStars: null,
      };
      setRatingAvg(next.ratingAvg);
      setRatingCount(next.ratingCount);
      onRated?.(next);
      queryClient.invalidateQueries({ queryKey: ["nearby-shops"] });
      queryClient.invalidateQueries({ queryKey: ["shop-details", shopId] });
      toast.info("Your star rating was removed");
    } catch {
      setUserStars(prevStars);
      toast.error("Network error while removing rating");
    } finally {
      setSaving(false);
    }
  };

  const activeVisualStar = hoveredStar ?? userStars ?? 0;

  if (variant === "card") {
    return (
      <div className="mb-7 rounded-2xl bg-[#E9F0FF]/55 border border-[#A5B4DE]/50 p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <p className="text-sm font-bold text-slate-900">
            {userStars ? `Your Rating: ${userStars}/5 ★` : "Give Stars (Optional)"}
          </p>
          <p className="text-xs text-slate-600 mt-0.5">
            {ratingCount > 0 && ratingAvg !== null
              ? `${ratingAvg.toFixed(1)} average from ${ratingCount} ${
                  ratingCount === 1 ? "person" : "people"
                } · Tap any star to rate or change`
              : "Tap a star if you'd like to rate this print shop"}
          </p>
        </div>

        <div className="flex items-center gap-1">
          {[1, 2, 3, 4, 5].map((star) => {
            const filled = star <= activeVisualStar;
            return (
              <button
                key={star}
                type="button"
                disabled={saving}
                aria-label={`Give ${star} ${star === 1 ? "star" : "stars"} to ${shopName || "shop"}`}
                onMouseEnter={() => setHoveredStar(star)}
                onMouseLeave={() => setHoveredStar(null)}
                onClick={() => handleGiveStar(star)}
                className="min-w-[44px] min-h-[44px] rounded-xl flex items-center justify-center transition-transform active:scale-90 hover:bg-white/80 disabled:opacity-60"
              >
                <Star
                  className={`w-6 h-6 transition-colors ${
                    filled
                      ? "text-[#2A5BE9] fill-[#2A5BE9]"
                      : "text-slate-300 fill-transparent hover:text-[#4B74E5]"
                  }`}
                />
              </button>
            );
          })}
          {userStars !== null && (
            <button
              type="button"
              disabled={saving}
              onClick={handleRemoveStar}
              className="ml-1 text-xs font-bold text-slate-500 hover:text-slate-800 px-2 min-h-[36px]"
            >
              Clear
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-100">
      <span className="text-[11px] font-semibold text-slate-500">
        {userStars ? `You rated ${userStars}★` : "Rate shop (optional)"}
      </span>
      <div className="flex items-center gap-0.5">
        {[1, 2, 3, 4, 5].map((star) => {
          const filled = star <= activeVisualStar;
          return (
            <button
              key={star}
              type="button"
              disabled={saving}
              aria-label={`Rate ${shopName || "shop"} ${star} ${star === 1 ? "star" : "stars"}`}
              onMouseEnter={() => setHoveredStar(star)}
              onMouseLeave={() => setHoveredStar(null)}
              onClick={() => handleGiveStar(star)}
              className="min-w-[32px] min-h-[36px] rounded-lg flex items-center justify-center hover:bg-[#E9F0FF]/70 active:scale-90 transition-all disabled:opacity-60"
            >
              <Star
                className={`w-4 h-4 transition-colors ${
                  filled ? "text-[#2A5BE9] fill-[#2A5BE9]" : "text-slate-300 hover:text-[#4B74E5]"
                }`}
              />
            </button>
          );
        })}
      </div>
    </div>
  );
}
