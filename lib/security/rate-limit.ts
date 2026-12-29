// lib/security/rate-limit.ts
// Rate limiting via Upstash Redis when UPSTASH_REDIS_REST_URL /
// UPSTASH_REDIS_REST_TOKEN are set; otherwise a per-instance in-memory
// fallback (best effort only — not shared across serverless instances).
// Previously Redis.fromEnv() ran at import time and threw when the env vars
// were absent, taking down every route that imported this module.
import { Ratelimit } from "@upstash/ratelimit";
import { Redis } from "@upstash/redis";

const hasUpstash = Boolean(
  process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN
);

export const redis: any = hasUpstash
  ? Redis.fromEnv()
  : (() => {
      const store = new Map<string, { value: string; expires: number }>();
      return {
        async get(key: string) {
          const hit = store.get(key);
          if (!hit || hit.expires < Date.now()) { store.delete(key); return null; }
          return hit.value;
        },
        async set(key: string, value: string, opts?: { ex?: number }) {
          // Bound the fallback store (also backs the paid-lookup cache):
          // evict oldest entries instead of growing without limit.
          if (!store.has(key) && store.size >= 5000) {
            for (const oldest of store.keys()) {
              store.delete(oldest);
              if (store.size < 4500) break;
            }
          }
          store.set(key, { value, expires: Date.now() + (opts?.ex ?? 60) * 1000 });
          return "OK";
        },
      };
    })();

const WINDOW_MS = 60_000;
const memoryHits = new Map<string, number[]>();

function memoryLimit(key: string, limit: number): boolean {
  const now = Date.now();
  if (memoryHits.size > 10_000) memoryHits.clear(); // crude bound
  const hits = (memoryHits.get(key) ?? []).filter((t) => now - t < WINDOW_MS);
  if (hits.length >= limit) { memoryHits.set(key, hits); return false; }
  hits.push(now);
  memoryHits.set(key, hits);
  return true;
}

const upstashLimiters = new Map<number, Ratelimit>();
function upstashLimiter(limit: number): Ratelimit {
  let l = upstashLimiters.get(limit);
  if (!l) {
    l = new Ratelimit({ redis, limiter: Ratelimit.slidingWindow(limit, "60 s"), analytics: true });
    upstashLimiters.set(limit, l);
  }
  return l;
}

async function limitKey(key: string, limit = 20): Promise<{ success: boolean }> {
  if (!hasUpstash) return { success: memoryLimit(key, limit) };
  try {
    const { success } = await upstashLimiter(limit).limit(key);
    return { success };
  } catch (e) {
    // Fail open on limiter outage (availability), but make it visible in logs.
    console.error("[rate-limit] limiter error, allowing request:", e);
    return { success: true };
  }
}

export const rateLimiter = { limit: (key: string) => limitKey(key, 20) };

export function getClientIp(req: Request): string {
  // NOTE: x-forwarded-for is only trustworthy behind a proxy that overwrites
  // it (e.g. Vercel). Do not rely on this for authorization decisions.
  return (
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    req.headers.get("x-real-ip") ||
    "unknown"
  );
}

/** Returns true if the request is within the limit for this bucket+IP. */
export async function checkRateLimit(
  req: Request,
  bucket: string,
  limit = 20
): Promise<boolean> {
  const { success } = await limitKey(`${bucket}:${getClientIp(req)}`, limit);
  return success;
}
