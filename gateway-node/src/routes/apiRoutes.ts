import { Router } from "express";
import { ProxyController } from "../controllers/proxyController.js";

export function createApiRoutes(controller: ProxyController): Router {
  const router = Router();
  router.post("/proxy", controller.handleProxy);
  router.get("/breaker/status", controller.getStatus);
  router.post("/breaker/reset", controller.reset);
  router.post("/services/register", controller.registerService);
  router.get("/services/registered", controller.listRegisteredServices);
  router.post("/services/remove", controller.removeRegisteredService);
  return router;
}
