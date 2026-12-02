import { config } from "./config.js";
import { getRedis, isRedisHealthy, setRedisHealthy, type RedisLike } from "./redis.js";
import type { BreakerSnapshot, BreakerState } from "./types.js";

const MEMORY_STATE = new Map<string, { state: BreakerState; failures: number; lastFailureTime: number | null; openedAt: number | null }>();

function now(): number {
  return Date.now();
}

function mem(service: string) {
  const existing = MEMORY_STATE.get(service);
  if (existing) return existing;
  const fresh = { state: "CLOSED" as BreakerState, failures: 0, lastFailureTime: null, openedAt: null };
  MEMORY_STATE.set(service, fresh);
  return fresh;
}

function keys(service: string) {
  return {
    state: `breaker:${service}:state`,
    failures: `breaker:${service}:failures`,
    lastFailure: `breaker:${service}:last_failure`,
    openedAt: `breaker:${service}:opened_at`,
  };
}

export class BreakerStore {
  constructor(private redis: RedisLike = getRedis()) {}

  private allowMemoryFallback(): boolean {
    return config.redisFailMode === "fail-open";
  }

  private async withRedis<T>(fn: () => Promise<T>, fallback: () => T): Promise<T> {
    try {
      const result = await fn();
      setRedisHealthy(true);
      return result;
    } catch (err) {
      setRedisHealthy(false);
      console.error("[breaker-store] redis unavailable, using fallback", (err as Error).message);
      if (this.allowMemoryFallback()) return fallback();
      throw err;
    }
  }

  async getSnapshot(service: string): Promise<BreakerSnapshot> {
    const k = keys(service);
    return this.withRedis(async () => {
      const [state, failures, lastFailure, openedAt] = await Promise.all([
        this.redis.get(k.state),
        this.redis.get(k.failures),
        this.redis.get(k.lastFailure),
        this.redis.get(k.openedAt),
      ]);
      const snapshot: BreakerSnapshot = {
        service,
        state: (state as BreakerState) ?? "CLOSED",
        failures: failures ? Number(failures) : 0,
        lastFailureTime: lastFailure ? Number(lastFailure) : null,
        openedAt: openedAt ? Number(openedAt) : null,
      };
      // Promote OPEN -> HALF_OPEN after cooldown.
      if (snapshot.state === "OPEN" && snapshot.openedAt) {
        const elapsed = now() - snapshot.openedAt;
        if (elapsed >= config.breaker.resetTimeout) {
          await this.transitionToHalfOpen(service);
          snapshot.state = "HALF_OPEN";
        }
      }
      return snapshot;
    }, () => ({ service, ...mem(service) }));
  }

  async recordSuccess(service: string): Promise<BreakerSnapshot> {
    const k = keys(service);
    return this.withRedis(async () => {
      await Promise.all([
        this.redis.set(k.state, "CLOSED"),
        this.redis.set(k.failures, "0"),
        this.redis.del(k.openedAt),
      ]);
      return this.getSnapshot(service);
    }, () => {
      const m = mem(service);
      m.state = "CLOSED";
      m.failures = 0;
      m.openedAt = null;
      return { service, ...m };
    });
  }

  async recordFailure(service: string): Promise<BreakerSnapshot> {
    const k = keys(service);
    return this.withRedis(async () => {
      const failureCount = await this.redis.incr(k.failures);
      // Keep a rolling window for failures; TTL resets the window.
      await this.redis.expire(k.failures, Math.max(30, Math.ceil(config.breaker.resetTimeout / 1000) * 2));
      const ts = String(now());
      await this.redis.set(k.lastFailure, ts);

      const currentState = ((await this.redis.get(k.state)) as BreakerState) ?? "CLOSED";
      if (currentState === "HALF_OPEN") {
        await this.open(service);
      } else if (currentState === "CLOSED" && failureCount >= config.breaker.volumeThreshold) {
        // volumeThreshold reached - open breaker. For simplicity we open at threshold;
        // Opossum handles percentage locally, Redis enforces cluster-safe open.
        await this.open(service);
      }
      return this.getSnapshot(service);
    }, () => {
      const m = mem(service);
      m.failures += 1;
      m.lastFailureTime = now();
      if (m.state === "HALF_OPEN" || (m.state === "CLOSED" && m.failures >= config.breaker.volumeThreshold)) {
        m.state = "OPEN";
        m.openedAt = now();
      }
      return { service, ...m };
    });
  }

  async open(service: string): Promise<void> {
    const k = keys(service);
    const openedAt = String(now());
    // SET NX prevents race on opened_at; state is always set to OPEN.
    await this.withRedis(async () => {
      await this.redis.set(k.state, "OPEN");
      await this.redis.set(k.openedAt, openedAt, "NX");
      // Ensure opened_at exists even if NX skipped (first opener wins).
      const existing = await this.redis.get(k.openedAt);
      if (!existing) await this.redis.set(k.openedAt, openedAt);
    }, () => {
      const m = mem(service);
      m.state = "OPEN";
      if (!m.openedAt) m.openedAt = Number(openedAt);
    });
  }

  async transitionToHalfOpen(service: string): Promise<void> {
    const k = keys(service);
    await this.withRedis(async () => {
      // Only transition from OPEN to HALF_OPEN.
      const state = await this.redis.get(k.state);
      if (state === "OPEN") {
        await this.redis.set(k.state, "HALF_OPEN");
      }
    }, () => {
      const m = mem(service);
      if (m.state === "OPEN") m.state = "HALF_OPEN";
    });
  }

  async reset(service: string): Promise<BreakerSnapshot> {
    const k = keys(service);
    return this.withRedis(async () => {
      await Promise.all([
        this.redis.set(k.state, "CLOSED"),
        this.redis.set(k.failures, "0"),
        this.redis.del(k.lastFailure),
        this.redis.del(k.openedAt),
      ]);
      return this.getSnapshot(service);
    }, () => {
      MEMORY_STATE.set(service, { state: "CLOSED", failures: 0, lastFailureTime: null, openedAt: null });
      return { service, ...mem(service) };
    });
  }

  async canAttemptPrimary(service: string): Promise<boolean> {
    const snapshot = await this.getSnapshot(service);
    return snapshot.state !== "OPEN";
  }
}
