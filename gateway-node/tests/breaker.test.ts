import { describe, expect, it, vi, beforeEach } from "vitest";
import { BreakerStore } from "../src/breakerStore.js";

class FakeRedis {
  private data = new Map<string, string>();

  async get(key: string) {
    return this.data.has(key) ? this.data.get(key)! : null;
  }
  async set(key: string, value: string, mode?: string) {
    if (mode === "NX" && this.data.has(key)) return null;
    this.data.set(key, String(value));
    return "OK";
  }
  async incr(key: string) {
    const next = Number(this.data.get(key) ?? "0") + 1;
    this.data.set(key, String(next));
    return next;
  }
  async del(...keys: string[]) {
    let count = 0;
    for (const k of keys) if (this.data.delete(k)) count++;
    return count;
  }
  async expire() { return 1; }
  async pttl() { return -1; }
  async eval() { return null; }
  async ping() { return "PONG"; }
  on() {}
  async quit() {}
}

vi.mock("../src/redis.js", () => ({
  getRedis: () => new FakeRedis(),
  isRedisHealthy: () => true,
  setRedisHealthy: () => undefined,
}));

vi.mock("../src/config.js", () => ({
  config: {
    redisFailMode: "fail-open",
    breaker: {
      timeout: 3000,
      errorThresholdPercentage: 50,
      resetTimeout: 15000,
      volumeThreshold: 5,
    },
    fallbackCacheTtlSeconds: 300,
  },
}));

describe("BreakerStore", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("opens after consecutive failures reach volume threshold", async () => {
    const redis = new FakeRedis();
    const store = new BreakerStore(redis as any);

    for (let i = 0; i < 5; i++) {
      await store.recordFailure("service-a");
    }

    const snapshot = await store.getSnapshot("service-a");
    expect(snapshot.state).toBe("OPEN");
    expect(snapshot.failures).toBeGreaterThanOrEqual(5);
  });

  it("persists breaker state in redis", async () => {
    const redis = new FakeRedis();
    const storeA = new BreakerStore(redis as any);
    for (let i = 0; i < 5; i++) await storeA.recordFailure("service-a");

    // New store instance simulating another replica/process sharing same Redis.
    const storeB = new BreakerStore(redis as any);
    const snapshot = await storeB.getSnapshot("service-a");

    expect(snapshot.state).toBe("OPEN");
    expect(snapshot.openedAt).not.toBeNull();
  });

  it("resets breaker to CLOSED", async () => {
    const redis = new FakeRedis();
    const store = new BreakerStore(redis as any);
    for (let i = 0; i < 5; i++) await store.recordFailure("service-a");
    const reset = await store.reset("service-a");
    expect(reset.state).toBe("CLOSED");
    expect(reset.failures).toBe(0);
  });
});
