from fastapi.testclient import TestClient

from app.main import app

client = TestClient(app)


def test_read_non_critical_returns_degraded_response():
    response = client.post(
        "/fallback/decide",
        json={
            "service": "service-a",
            "operation_type": "read",
            "payload_preview": {"category": "catalog", "page": 1},
            "error_type": "error",
        },
    )
    assert response.status_code == 200
    body = response.json()
    assert body["strategy"] == "degraded_response"
    assert "degradada" in body["reason"].lower() or body["degraded_data"]


def test_write_is_rejected():
    response = client.post(
        "/fallback/decide",
        json={
            "service": "service-a",
            "operation_type": "write",
            "payload_preview": {"orderId": 123},
            "error_type": "timeout",
        },
    )
    assert response.status_code == 200
    body = response.json()
    assert body["strategy"] == "reject"


def test_timeout_read_can_use_direct_fallback():
    response = client.post(
        "/fallback/decide",
        json={
            "service": "service-a",
            "operation_type": "read",
            "payload_preview": {"query": "status"},
            "error_type": "timeout",
        },
    )
    assert response.status_code == 200
    body = response.json()
    assert body["strategy"] == "direct_fallback"
    assert body["target"] == "service_b"
