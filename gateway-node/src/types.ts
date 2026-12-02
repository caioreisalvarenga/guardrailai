export type BreakerState = "CLOSED" | "OPEN" | "HALF_OPEN";

export type FallbackStrategy =
  | "primary"
  | "direct_fallback"
  | "semantic_fallback"
  | "static";

export interface ProxyRequestBody {
  service: string;
  operation_type: "read" | "write" | "payment" | string;
  payload: Record<string, unknown>;
  /** Optional simulated failure mode for demo/testing. */
  simulate?: "timeout" | "error" | "none";
}

export interface SemanticFallbackRequest {
  service: string;
  operation_type: string;
  payload_preview: Record<string, unknown>;
  error_type: string;
}

export interface SemanticFallbackResponse {
  strategy: "direct_fallback" | "degraded_response" | "reject";
  target?: string;
  reason: string;
  degraded_data?: Record<string, unknown>;
}

export interface BreakerSnapshot {
  service: string;
  state: BreakerState;
  failures: number;
  lastFailureTime: number | null;
  openedAt: number | null;
}

export interface RegisteredService {
  id: string;
  name: string;
  url: string;
  method?: "GET" | "POST";
  description?: string;
  createdAt: number;
}
