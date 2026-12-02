export type BreakerState = "CLOSED" | "OPEN" | "HALF_OPEN";

export interface BreakerSnapshot {
  service: string;
  state: BreakerState;
  failures: number;
  lastFailureTime: number | null;
  openedAt: number | null;
}

const API_BASE = import.meta.env.VITE_API_BASE ?? "http://localhost:3000";

export async function fetchBreakerStatus(): Promise<BreakerSnapshot[]> {
  const res = await fetch(`${API_BASE}/api/breaker/status`);
  if (!res.ok) throw new Error("Falha ao buscar status");
  const data = await res.json();
  return data.breakers as BreakerSnapshot[];
}

export async function resetBreaker(service: string): Promise<void> {
  const res = await fetch(`${API_BASE}/api/breaker/reset`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ service }),
  });
  if (!res.ok) throw new Error("Falha ao resetar breaker");
}

export interface ProxyResponse {
  status: number;
  body: any;
  headers: Record<string, string>;
  latencyMs: number;
}

export interface ServiceInfo {
  id: string;
  name: string;
  type: string;
  description: string;
  testedBy: string[];
  url?: string;
  method?: string;
  dynamic?: boolean;
}

export async function fetchServices(): Promise<ServiceInfo[]> {
  const res = await fetch(`${API_BASE}/api/services`);
  if (!res.ok) throw new Error("Falha ao buscar serviços");
  const data = await res.json();
  return data.services as ServiceInfo[];
}

export async function registerService(input: { id: string; name: string; url: string; method: "GET" | "POST"; description?: string }): Promise<void> {
  const res = await fetch(`${API_BASE}/api/services/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.message || "Falha ao registrar serviço");
  }
}

export async function removeService(id: string): Promise<void> {
  const res = await fetch(`${API_BASE}/api/services/remove`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id }),
  });
  if (!res.ok) throw new Error("Falha ao remover serviço");
}

export async function sendProxyRequest(input: {
  service: string;
  operation_type: string;
  payload: Record<string, unknown>;
  simulate?: "timeout" | "error" | "none";
}): Promise<ProxyResponse> {
  const start = performance.now();
  const res = await fetch(`${API_BASE}/api/proxy`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  const latencyMs = performance.now() - start;
  const body = await res.json().catch(() => ({}));
  return {
    status: res.status,
    body,
    latencyMs,
    headers: {
      "X-Breaker-State": res.headers.get("X-Breaker-State") ?? "",
      "X-Fallback-Strategy": res.headers.get("X-Fallback-Strategy") ?? "",
      "X-Cache": res.headers.get("X-Cache") ?? "",
    },
  };
}
