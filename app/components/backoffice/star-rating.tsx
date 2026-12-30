"use client";
// Accessible 1–5 star rating input + read-only display. Radio-group
// semantics, 44px targets, navy/green palette.
import { Star } from "lucide-react";

export function StarRatingInput({
  value,
  onChange,
  name = "rating",
}: {
  value: number;
  onChange: (v: number) => void;
  name?: string;
}) {
  return (
    <div
      role="radiogroup"
      aria-label="Star rating"
      className="flex flex-wrap gap-1"
    >
      {[1, 2, 3, 4, 5].map((n) => (
        <button
          key={n}
          type="button"
          role="radio"
          aria-checked={value === n}
          aria-label={`${n} star${n === 1 ? "" : "s"}`}
          name={name}
          onClick={() => onChange(n)}
          className={`flex min-h-11 min-w-11 items-center justify-center rounded border px-2 focus:outline-none focus:ring-2 focus:ring-emerald-700 ${
            n <= value
              ? "border-emerald-700 bg-emerald-50 text-emerald-700"
              : "border-slate-300 bg-white text-slate-400 hover:bg-slate-50"
          }`}
        >
          <Star
            aria-hidden="true"
            className="h-6 w-6"
            fill={n <= value ? "currentColor" : "none"}
          />
        </button>
      ))}
      <span className="ml-2 self-center text-sm text-slate-600" aria-live="polite">
        {value ? `${value} of 5 stars` : "Select a rating"}
      </span>
    </div>
  );
}

export function StarRatingDisplay({ rating }: { rating: number }) {
  return (
    <span
      className="inline-flex items-center gap-0.5 text-emerald-700"
      role="img"
      aria-label={`${rating} of 5 stars`}
    >
      {[1, 2, 3, 4, 5].map((n) => (
        <Star
          key={n}
          aria-hidden="true"
          className="h-4 w-4"
          fill={n <= rating ? "currentColor" : "none"}
        />
      ))}
    </span>
  );
}
