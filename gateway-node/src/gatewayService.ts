import axios from "axios";
import crypto from "node:crypto";
import CircuitBreaker from "opossum";
import { config } from "./config.js";
import { BreakerStore } from "./breakerStore.js";
import { getRedis } from "./redis.js";
import type {
  BreakerSnapshot,
  FallbackStrategy,
  ProxyRequestBody,
  RegisteredService,
  SemanticFallbackRequest,
  SemanticFallbackResponse,
} from "./types.js";

export interface ProxyResult {
  status: number;
  body: Record<string, unknown>;
  headers: Record<string, string>;
}

export class GatewayService {
  private breakers = new Map<string, CircuitBreaker<[ProxyRequestBody], Record<string, unknown>>>();
  private store: BreakerStore;
  private registry = new Map<string, RegisteredService>();

  constructor(store = new BreakerStore()) {
    this.store = store;
  }

  registerService(input: { id: string; name: string; url: string; method?: "GET" | "POST"; description?: string }): RegisteredService {
    const url = new URL(input.url); // validates
    if (!["http:", "https:"].includes(url.protocol)) throw new Error("invalid_url_protocol");
    const service: RegisteredService = {
      id: input.id.trim(),
      name: input.name.trim() || input.id.trim(),
      url: url.toString(),
      method: input.method === "POST" ? "POST" : "GET",
      description: input.description?.trim(),
      createdAt: Date.now(),
    };
    if (!service.id) throw new Error("invalid_service_id");
    this.registry.set(service.id, service);
    return service;
  }

  listRegisteredServices(): RegisteredService[] {
    return Array.from(this.registry.values()).sort((a, b) => a.createdAt - b.createdAt);
  }

  removeRegisteredService(id: string): void {
    this.registry.delete(id);
  }

  getStore(): BreakerStore {
    return this.store;
  }

  private getBreaker(service: string) {
    const existing = this.breakers.get(service);
    if (existing) return existing;

    const breaker = new CircuitBreaker(async (req: ProxyRequestBody) => this.callPrimary(req), {
      timeout: config.breaker.timeout,
      errorThresholdPercentage: config.breaker.errorThresholdPercentage,
      resetTimeout: config.breaker.resetTimeout,
      volumeThreshold: config.breaker.volumeThreshold,
    });

    breaker.on("open", async () => {
      console.warn(`[breaker:${service}] open`);
      await this.store.open(service).catch(() => undefined);
    });
    breaker.on("halfOpen", async () => {
      console.info(`[breaker:${service}] half-open`);
      await this.store.transitionToHalfOpen(service).catch(() => undefined);
    });
    breaker.on("close", async () => {
      console.info(`[breaker:${service}] closed`);
      await this.store.recordSuccess(service).catch(() => undefined);
    });
    breaker.on("failure", async (err) => {
      console.warn(`[breaker:${service}] failure`, err?.message);
      await this.store.recordFailure(service).catch(() => undefined);
    });
    breaker.on("success", async () => {
      await this.store.recordSuccess(service).catch(() => undefined);
    });

    this.breakers.set(service, breaker);
    return breaker;
  }

  private async callPrimary(req: ProxyRequestBody): Promise<Record<string, unknown>> {
    if (req.simulate === "timeout") {
      await new Promise((_, reject) => setTimeout(() => reject(new Error("simulated_timeout")), config.breaker.timeout + 50));
    }
    if (req.simulate === "error") {
      throw new Error("simulated_failure");
    }

    const registered = this.registry.get(req.service);
    if (registered) {
      const method = registered.method ?? "GET";
      const response = method === "GET"
        ? await axios.get(registered.url, { timeout: config.breaker.timeout, params: req.payload })
        : await axios.post(registered.url, req.payload, { timeout: config.breaker.timeout });
      return typeof response.data === "object" && response.data !== null
        ? (response.data as Record<string, unknown>)
        : { data: response.data };
    }

    const response = await axios.post(`${config.primaryServiceUrl}/process`, req, {
      timeout: config.breaker.timeout,
    });
    return typeof response.data === "object" && response.data !== null
      ? (response.data as Record<string, unknown>)
      : { data: response.data };
  }

  private async callDirectFallback(req: ProxyRequestBody): Promise<Record<string, unknown>> {
    const response = await axios.post(`${config.fallbackServiceUrl}/process`, req, { timeout: 1500 });
    return typeof response.data === "object" && response.data !== null
      ? (response.data as Record<string, unknown>)
      : { data: response.data };
  }

  private cacheKey(req: ProxyRequestBody): string {
    const hash = crypto.createHash("sha256").update(JSON.stringify({ service: req.service, operation_type: req.operation_type, payload: req.payload })).digest("hex");
    return `fallback_cache:${hash}`;
  }

  private async getCachedFallback(req: ProxyRequestBody): Promise<Record<string, unknown> | null> {
    try {
      const raw = await getRedis().get(this.cacheKey(req));
      return raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  }

  private async setCachedFallback(req: ProxyRequestBody, value: Record<string, unknown>): Promise<void> {
    try {
      await getRedis().set(this.cacheKey(req), JSON.stringify(value), "EX", config.fallbackCacheTtlSeconds);
    } catch (err) {
      console.warn("[cache] failed to set fallback cache", (err as Error).message);
    }
  }

  private async getSemanticDecision(req: ProxyRequestBody, errorType: string): Promise<SemanticFallbackResponse | null> {
    const payload: SemanticFallbackRequest = {
      service: req.service,
      operation_type: req.operation_type,
      payload_preview: Object.fromEntries(Object.entries(req.payload).slice(0, 8)),
      error_type: errorType,
    };
    try {
      const response = await axios.post<SemanticFallbackResponse>(`${config.semanticFallbackUrl}/fallback/decide`, payload, {
        timeout: config.semanticTimeoutMs,
      });
      return response.data;
    } catch (err) {
      console.error("[semantic-fallback] failed", (err as Error).message);
      return null;
    }
  }

  private staticFallback(reason: string): ProxyResult {
    return {
      status: 503,
      body: {
        error: "service_unavailable",
        message: "Serviço temporariamente indisponível. Tente novamente em instantes.",
        reason,
      },
      headers: {},
    };
  }

  async handleProxy(req: ProxyRequestBody): Promise<ProxyResult> {
    const snapshot = await this.store.getSnapshot(req.service);
    const breaker = this.getBreaker(req.service);

    // If Redis says OPEN, do not call primary - go to semantic fallback.
    if (snapshot.state === "OPEN") {
      return this.handleOpenBreaker(req, snapshot, "breaker_open");
    }

    try {
      const data = await breaker.fire(req);
      const after = await this.store.getSnapshot(req.service);
      return {
        status: 200,
        body: { ok: true, source: "primary", data },
        headers: {
          "X-Breaker-State": after.state,
          "X-Fallback-Strategy": "primary",
          "X-Cache": "MISS",
        },
      };
    } catch (err) {
      const errorType = (err as Error).message.includes("timeout") ? "timeout" : "error";
      const after = await this.store.getSnapshot(req.service);
      if (after.state === "OPEN") {
        return this.handleOpenBreaker(req, after, errorType);
      }
      // Breaker still closed/half-open but call failed - return semantic/static decision for this request.
      return this.handleOpenBreaker(req, after, errorType);
    }
  }

  private async handleOpenBreaker(req: ProxyRequestBody, snapshot: BreakerSnapshot, errorType: string): Promise<ProxyResult> {
    const cached = await this.getCachedFallback(req);
    const decision = await this.getSemanticDecision(req, errorType);

    if (!decision) {
      const fallback = this.staticFallback("semantic_fallback_unavailable");
      return {
        ...fallback,
        headers: {
          "X-Breaker-State": snapshot.state,
          "X-Fallback-Strategy": "static",
          "X-Cache": cached ? "HIT" : "MISS",
        },
      };
    }

    if (decision.strategy === "reject") {
      return {
        status: 503,
        body: {
          ok: false,
          error: "rejected",
          reason: decision.reason,
          strategy: decision.strategy,
        },
        headers: {
          "X-Breaker-State": snapshot.state,
          "X-Fallback-Strategy": "semantic_fallback",
          "X-Cache": "MISS",
        },
      };
    }

    if (decision.strategy === "direct_fallback") {
      try {
        const data = await this.callDirectFallback(req);
        const body = { ok: true, source: "direct_fallback", reason: decision.reason, data };
        await this.setCachedFallback(req, body);
        return {
          status: 200,
          body,
          headers: {
            "X-Breaker-State": snapshot.state,
            "X-Fallback-Strategy": "direct_fallback",
            "X-Cache": "MISS",
          },
        };
      } catch (err) {
        console.error("[direct-fallback] failed", (err as Error).message);
        if (cached) {
          return {
            status: 200,
            body: { ...cached, source: "cache", reason: "direct_fallback_failed_using_cache" },
            headers: {
              "X-Breaker-State": snapshot.state,
              "X-Fallback-Strategy": "semantic_fallback",
              "X-Cache": "HIT",
            },
          };
        }
        const fallback = this.staticFallback("direct_fallback_failed");
        return {
          ...fallback,
          headers: {
            "X-Breaker-State": snapshot.state,
            "X-Fallback-Strategy": "static",
            "X-Cache": "MISS",
          },
        };
      }
    }

    // degraded_response
    if (cached) {
      return {
        status: 200,
        body: {
          ok: true,
          source: "degraded_cache",
          reason: decision.reason,
          data: cached.data ?? cached,
        },
        headers: {
          "X-Breaker-State": snapshot.state,
          "X-Fallback-Strategy": "semantic_fallback",
          "X-Cache": "HIT",
        },
      };
    }

    const degraded = {
      ok: true,
      source: "degraded_response",
      reason: decision.reason,
      data: decision.degraded_data ?? { message: "Resposta degradada: dados indisponíveis no momento." },
    };
    await this.setCachedFallback(req, degraded);
    return {
      status: 200,
      body: degraded,
      headers: {
        "X-Breaker-State": snapshot.state,
        "X-Fallback-Strategy": "semantic_fallback",
        "X-Cache": "MISS",
      },
    };
  }

  async getStatus(service?: string): Promise<BreakerSnapshot[]> {
    const services = service
      ? [service]
      : Array.from(new Set([...this.breakers.keys(), "service-a", ...this.registry.keys()]));
    const snapshots = await Promise.all(services.map((s) => this.store.getSnapshot(s)));
    return snapshots;
  }

  async reset(service: string): Promise<BreakerSnapshot> {
    const breaker = this.breakers.get(service);
    breaker?.close();
    return this.store.reset(service);
  }
}
