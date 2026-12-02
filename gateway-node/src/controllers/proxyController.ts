import type { Request, Response } from "express";
import { GatewayService } from "../gatewayService.js";
import type { ProxyRequestBody } from "../types.js";

export class ProxyController {
  constructor(private readonly gatewayService: GatewayService) {}

  /** POST /api/proxy - aplica resiliência e fallback semântico. */
  handleProxy = async (req: Request, res: Response) => {
    const body = req.body as ProxyRequestBody;
    if (!body?.service || !body?.operation_type) {
      return res.status(400).json({ error: "invalid_request", message: "service and operation_type are required" });
    }

    const result = await this.gatewayService.handleProxy({
      service: body.service,
      operation_type: body.operation_type,
      payload: body.payload ?? {},
      simulate: body.simulate,
    });

    for (const [k, v] of Object.entries(result.headers)) res.setHeader(k, v);
    return res.status(result.status).json(result.body);
  };

  /** GET /api/breaker/status - estado atual por serviço. */
  getStatus = async (req: Request, res: Response) => {
    const serviceName = typeof req.query.service === "string" ? req.query.service : undefined;
    const snapshots = await this.gatewayService.getStatus(serviceName);
    return res.json({ breakers: snapshots });
  };

  /** POST /api/breaker/reset - reset manual do breaker. */
  reset = async (req: Request, res: Response) => {
    const serviceName = typeof req.body?.service === "string" ? req.body.service : "service-a";
    const snapshot = await this.gatewayService.reset(serviceName);
    return res.json({ ok: true, breaker: snapshot });
  };

  /** POST /api/services/register - registra serviço externo dinâmico para teste. */
  registerService = async (req: Request, res: Response) => {
    try {
      const { id, name, url, method, description } = req.body ?? {};
      if (!id || !url) return res.status(400).json({ error: "invalid_request", message: "id and url are required" });
      const service = this.gatewayService.registerService({
        id: String(id),
        name: String(name ?? id),
        url: String(url),
        method: method === "POST" ? "POST" : "GET",
        description: description ? String(description) : undefined,
      });
      return res.status(201).json({ ok: true, service });
    } catch (err) {
      return res.status(400).json({ error: "invalid_service", message: (err as Error).message });
    }
  };

  /** GET /api/services/registered - lista serviços externos registrados. */
  listRegisteredServices = async (_req: Request, res: Response) => {
    return res.json({ services: this.gatewayService.listRegisteredServices() });
  };

  /** POST /api/services/remove - remove serviço externo registrado. */
  removeRegisteredService = async (req: Request, res: Response) => {
    const id = typeof req.body?.id === "string" ? req.body.id : "";
    if (!id) return res.status(400).json({ error: "invalid_request", message: "id is required" });
    this.gatewayService.removeRegisteredService(id);
    return res.json({ ok: true });
  };
}
