import express from "express";
import { ProxyController } from "./controllers/proxyController.js";
import { createApiRoutes } from "./routes/apiRoutes.js";
import { GatewayService } from "./gatewayService.js";

const SERVICE_CATALOG = [
  {
    id: "service-a",
    name: "Serviço Principal (Catálogo)",
    type: "primário",
    description: "Serviço principal protegido pelo gateway. É chamado primeiro quando o sistema está saudável.",
    testedBy: ["requisição normal", "simulação de erro", "simulação de timeout"],
  },
  {
    id: "service-b",
    name: "Serviço Alternativo",
    type: "fallback direto",
    description: "Serviço secundário usado quando o fallback semântico decide redirecionar a requisição.",
    testedBy: ["fallback direto em timeout"],
  },
  {
    id: "semantic-fallback",
    name: "Decisor Semântico (IA/Regras)",
    type: "fallback semântico",
    description: "Serviço Python que analisa o contexto da falha e decide: degradar, redirecionar ou rejeitar.",
    testedBy: ["decisão automática durante falhas"],
  },
  {
    id: "redis",
    name: "Redis (Memória Compartilhada)",
    type: "infraestrutura",
    description: "Guarda o estado do breaker e cache de respostas degradadas, compartilhado entre réplicas.",
    testedBy: ["persistência de estado", "cache HIT/MISS"],
  },
];

export function createApp(service = new GatewayService()) {
  const app = express();
  app.use(express.json());

  // CORS para dashboard local/docker.
  app.use((req, res, next) => {
    res.header("Access-Control-Allow-Origin", "*");
    res.header("Access-Control-Allow-Headers", "Content-Type");
    res.header("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
    res.header("Access-Control-Expose-Headers", "X-Breaker-State, X-Fallback-Strategy, X-Cache");
    if (req.method === "OPTIONS") return res.sendStatus(204);
    next();
  });

  app.get("/health", (_req, res) => {
    res.json({ ok: true });
  });

  app.get("/api/services", (_req, res) => {
    const dynamic = service.listRegisteredServices().map((s) => ({
      id: s.id,
      name: s.name,
      type: "externo",
      description: s.description || `Serviço externo registrado dinamicamente (${s.method ?? "GET"} ${s.url}).`,
      testedBy: ["requisição pelo simulador", "monitoramento de breaker"],
      url: s.url,
      method: s.method ?? "GET",
      dynamic: true,
    }));
    res.json({ services: [...SERVICE_CATALOG, ...dynamic] });
  });

  const controller = new ProxyController(service);
  app.use("/api", createApiRoutes(controller));

  return { app, service };
}
