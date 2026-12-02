import dotenv from "dotenv";

dotenv.config();

function numberEnv(name: string, fallback: number): number {
  const value = process.env[name];
  if (value === undefined || value === "") return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export const config = {
  port: numberEnv("PORT", 3000),
  redisUrl: process.env.REDIS_URL ?? "redis://localhost:6379",
  primaryServiceUrl: process.env.PRIMARY_SERVICE_URL ?? "http://localhost:4001",
  fallbackServiceUrl: process.env.FALLBACK_SERVICE_URL ?? "http://localhost:4002",
  semanticFallbackUrl: process.env.SEMANTIC_FALLBACK_URL ?? "http://localhost:8000",
  semanticTimeoutMs: numberEnv("SEMANTIC_TIMEOUT_MS", 500),
  redisFailMode: (process.env.REDIS_FAIL_MODE ?? "fail-open") as "fail-open" | "fail-closed",
  breaker: {
    timeout: numberEnv("BREAKER_TIMEOUT_MS", 3000),
    errorThresholdPercentage: numberEnv("BREAKER_ERROR_THRESHOLD_PERCENTAGE", 50),
    resetTimeout: numberEnv("BREAKER_RESET_TIMEOUT_MS", 15000),
    volumeThreshold: numberEnv("BREAKER_VOLUME_THRESHOLD", 5),
  },
  fallbackCacheTtlSeconds: numberEnv("FALLBACK_CACHE_TTL_SECONDS", 300),
};
