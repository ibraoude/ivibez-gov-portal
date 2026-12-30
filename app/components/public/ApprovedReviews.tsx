"use client";

// Approved public client reviews for /reviews. Only reviews the
// client consented to share AND an admin approved appear here (served
// by /api/client-reviews/public). Renders nothing until real approved
// reviews exist — never invented testimonials.
import { useEffect, useState } from "react";
import { Star } from "lucide-react";

interface PublicReview {
  id: string;
  rating: number;
  comment: string | null;
  displayName: string;
  contractTitle: string | null;
  approvedAt: string | null;
}

export function ApprovedReviews() {
  const [reviews, setReviews] = useState<PublicReview[]>([]);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/client-reviews/public")
      .then((r) => r.json())
      .then((json) => {
        if (!cancelled && Array.isArray(json?.reviews))
          setReviews(json.reviews);
      })
      .catch(() => {
        /* no public reviews section on failure */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (!reviews.length) return null;

  return (
    <section className="section" aria-labelledby="approved-reviews">
      <div className="container">
        <div className="section-head">
          <div className="section-label">Client reviews</div>
          <h2 id="approved-reviews" className="section-title">
            What clients say
          </h2>
        </div>
        <div className="pillars">
          {reviews.map((r) => (
            <article key={r.id} className="pillar">
              <span
                role="img"
                aria-label={`${r.rating} of 5 stars`}
                style={{ display: "inline-flex", gap: 2, color: "#15803d" }}
              >
                {[1, 2, 3, 4, 5].map((n) => (
                  <Star
                    key={n}
                    aria-hidden="true"
                    size={16}
                    fill={n <= r.rating ? "currentColor" : "none"}
                  />
                ))}
              </span>
              {r.comment && <p className="prop-card-body">“{r.comment}”</p>}
              <p className="prop-card-body">
                — {r.displayName}
                {r.contractTitle ? ` · ${r.contractTitle}` : ""}
              </p>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}
