from fastapi import FastAPI
from pydantic import BaseModel, Field
from typing import Any, Literal

app = FastAPI(title="Guardrail AI - Semantic Fallback Service", version="1.0.0")


class FallbackRequest(BaseModel):
    service: str
    operation_type: str
    payload_preview: dict[str, Any] = Field(default_factory=dict)
    error_type: str


class FallbackResponse(BaseModel):
    strategy: Literal["direct_fallback", "degraded_response", "reject"]
    target: str | None = None
    reason: str
    degraded_data: dict[str, Any] | None = None


CRITICAL_OPERATIONS = {"write", "payment"}
NON_CRITICAL_READ_HINTS = {"catalog", "profile", "recommendation", "search", "list", "public"}


def is_non_critical_read(req: FallbackRequest) -> bool:
    if req.operation_type.lower() != "read":
        return False
    payload_text = " ".join(f"{k}={v}" for k, v in req.payload_preview.items()).lower()
    if any(hint in payload_text for hint in NON_CRITICAL_READ_HINTS):
        return True
    # Default: reads are treated as degradable unless explicitly marked critical.
    return req.payload_preview.get("critical") is not True


def decide(req: FallbackRequest) -> FallbackResponse:
    op = req.operation_type.lower()
    error = req.error_type.lower()

    # Never degrade writes/payments.
    if op in CRITICAL_OPERATIONS:
        return FallbackResponse(
            strategy="reject",
            reason=f"Operação crítica '{op}' não pode ser degradada; falha deve ser propagada com segurança.",
        )

    # Timeout with secondary provider configured -> direct fallback.
    if error == "timeout":
        return FallbackResponse(
            strategy="direct_fallback",
            target="service_b",
            reason="Timeout no primário; operação elegível para provider secundário.",
        )

    # Non-critical read -> degraded response.
    if is_non_critical_read(req):
        degraded = {
            "message": "Resposta degradada baseada em cache/padrão.",
            "service": req.service,
            "operation_type": req.operation_type,
            "fallback": True,
        }
        # Preserve safe preview fields for UI usefulness.
        for k, v in req.payload_preview.items():
            if k in {"id", "query", "category", "page", "limit"}:
                degraded[k] = v
        return FallbackResponse(
            strategy="degraded_response",
            reason="Leitura não crítica; retornando resposta degradada.",
            degraded_data=degraded,
        )

    return FallbackResponse(
        strategy="reject",
        reason="Não foi possível identificar uma estratégia de fallback segura para este contexto.",
    )


@app.get("/health")
def health() -> dict[str, bool]:
    return {"ok": True}


@app.post("/fallback/decide", response_model=FallbackResponse)
def fallback_decide(req: FallbackRequest) -> FallbackResponse:
    return decide(req)
