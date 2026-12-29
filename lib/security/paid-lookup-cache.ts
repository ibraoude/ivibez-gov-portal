// lib/security/paid-lookup-cache.ts — server-only.
// Cache for paid third-party lookups (RentCast, Google Geocoding) so
// repeat requests for the same address do not spend API quota again.
// Backed by the same Redis handle as rate limiting: Upstash when
// configured (shared across instances), in-memory fallback otherwise.
// Keys are SHA-256 hashes — raw addresses are never used as cache keys.
// Cache failures are non-fatal: callers fall through to the paid API.

import crypto from "node:crypto";
import { redis } from "@/lib/security/rate-limit";

function cacheKey(bucket: string, normalizedInput: string): string {
  const digest = crypto
    .createHash("sha256")
    .update(normalizedInput, "utf8")
    .digest("hex");
  return `paid-lookup:${bucket}:${digest}`;
}

export function normalizeLookupInput(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ").replace(/[.,]/g, "");
}

export async function getCachedLookup<T>(
  bucket: string,
  normalizedInput: string
): Promise<T | null> {
  try {
    const raw = await redis.get(cacheKey(bucket, normalizedInput));
    if (!raw) return null;
    return (typeof raw === "string" ? JSON.parse(raw) : raw) as T;
  } catch {
    return null;
  }
}

export async function setCachedLookup(
  bucket: string,
  normalizedInput: string,
  value: unknown,
  ttlSeconds: number
): Promise<void> {
  try {
    await redis.set(cacheKey(bucket, normalizedInput), JSON.stringify(value), {
      ex: ttlSeconds,
    });
  } catch {
    // Non-fatal: next request just pays for the lookup again.
  }
}
