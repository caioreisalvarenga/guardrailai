# Guardrail AI

Guardrail AI é um gateway resiliente para proteger chamadas a serviços downstream com **Circuit Breaker distribuído (Redis)**, **fallback semântico via FastAPI/Python** e **dashboard React** para observabilidade e simulação de falhas.

## Problema

Em arquiteturas distribuídas, falhas em serviços downstream são inevitáveis: timeout, indisponibilidade, deploy quebrado, saturação. Um gateway ingênuo apenas repassa a chamada e, quando o downstream falha, devolve erro ao cliente — gerando cascata de falhas, desperdício de recursos e má experiência.

Um **circuit breaker simples** já melhora o cenário ao "abrir" após falhas e evitar chamadas a um serviço doente. Mas ele normalmente termina em um fallback genérico (erro 503).

O **fallback semântico** adiciona uma camada de decisão: diante do contexto da requisição (tipo de operação, criticidade, payload, tipo de erro), o sistema escolhe a melhor estratégia:

- **`direct_fallback`**: redirecionar para provider secundário.
- **`degraded_response`**: retornar resposta degradada útil (cache/default) para leituras não críticas.
- **`reject`**: falhar com segurança para operações críticas (`write`/`payment`), onde degradar seria perigoso.

Isso transforma o gateway de um componente puramente de infraestrutura em um **gateway inteligente de resiliência**.

## Arquitetura

```text
[React Dashboard]
       │
       ▼
[Node.js Gateway API] ←→ [Redis]
       │
       ├──→ [Serviço Primário / Serviço Externo Registrado]
       │
       ├──→ [Serviço B: Fallback Direto]
       │
       └──→ [Python FastAPI: Fallback Semântico]
```

### Fluxo

1. O frontend envia uma requisição para `POST /api/proxy` no Gateway Node.js.
2. O gateway consulta o estado do Circuit Breaker no Redis (`CLOSED`, `OPEN`, `HALF_OPEN`).
3. Se **CLOSED/HALF_OPEN**: tenta o serviço primário (envolvido por Opossum). Sucesso fecha/estabiliza o breaker; falha incrementa contador no Redis.
4. Se **OPEN** (ou a chamada falha e requer decisão): não insiste no primário. O Node chama `POST /fallback/decide` no FastAPI com contexto da falha.
5. O Python analisa o contexto e retorna estratégia: `direct_fallback`, `degraded_response` ou `reject`.
6. O Node executa a estratégia, cacheia resposta degradada no Redis quando aplicável e retorna ao frontend.
7. A resposta inclui headers de observabilidade: `X-Breaker-State`, `X-Fallback-Strategy`, `X-Cache`.

## Stack

| Camada | Tecnologia | Responsabilidade |
|---|---|---|
| Frontend | React + TypeScript + Vite + TanStack Query + Tailwind | Dashboard, simulador de falha, registro de serviços externos, métricas, doação via Pix |
| Gateway | Node.js + Express + TypeScript + Opossum + Axios | Proxy, circuit breaker, orquestração de fallback, API do dashboard |
| Fallback semântico | Python + FastAPI + Pydantic | Decisão semântica de estratégia de fallback |
| Estado/Cache | Redis (ioredis) | Estado compartilhado do breaker + cache de fallback |
| Infra | Docker Compose, Kubernetes | Execução local e deploy orquestrado |

## Estrutura do Repositório

```text
.
├── dashboard/                  # React + Vite + Tailwind + TanStack Query
│   ├── src/
│   │   ├── App.tsx             # UI: visão geral, serviços, simulador, métricas, doação
│   │   ├── api.ts              # Cliente HTTP do gateway
│   │   ├── pix.ts              # Geração de payload Pix Copia e Cola (BR Code)
│   │   └── main.tsx
│   ├── Dockerfile
│   └── package.json
├── gateway-node/               # Node.js + Express + Opossum + Redis
│   ├── src/
│   │   ├── app.ts              # App Express, CORS, catálogo de serviços
│   │   ├── index.ts            # Bootstrap do servidor
│   │   ├── config.ts           # Variáveis de ambiente
│   │   ├── types.ts            # Contratos TypeScript
│   │   ├── redis.ts            # Cliente Redis
│   │   ├── breakerStore.ts     # Estado do breaker (Redis + fallback memória)
│   │   ├── gatewayService.ts   # Orquestração: primário, fallback, cache
│   │   ├── controllers/
│   │   │   └── proxyController.ts
│   │   └── routes/
│   │       └── apiRoutes.ts
│   ├── tests/
│   │   └── breaker.test.ts
│   ├── Dockerfile
│   └── package.json
├── fallback-python/            # FastAPI + decisão semântica
│   ├── app/
│   │   └── main.py
│   ├── tests/
│   │   └── test_fallback.py
│   ├── Dockerfile
│   └── requirements.txt
├── k8s/                        # ConfigMap, Redis StatefulSet, Deployments, Services, HPAs
│   ├── configmap.yaml
│   ├── redis.yaml
│   ├── gateway-node.yaml
│   └── fallback-python.yaml
├── docker-compose.yml
└── README.md
```

## Funcionalidades

### Gateway Node.js

- **Proxy resiliente**: recebe requisições, aplica circuit breaker e executa fallback.
- **Circuit breaker distribuído**: estado canônico no Redis, com fallback em memória configurável.
- **Fallback semântico**: consulta o serviço Python para decidir entre `direct_fallback`, `degraded_response` ou `reject`.
- **Cache de respostas degradadas**: respostas degradadas podem ser cacheadas no Redis (`fallback_cache:{hash}`).
- **Serviços externos dinâmicos**: permite registrar APIs externas para teste pelo dashboard/simulador.
- **Observabilidade por headers**: expõe `X-Breaker-State`, `X-Fallback-Strategy` e `X-Cache`.

### Fallback Python (FastAPI)

- **Decisão determinística e explicável**: regras claras baseadas em tipo de operação e erro.
- **Segurança por padrão**: operações críticas (`write`, `payment`) não são degradadas.
- **Isolamento**: permite evoluir para ML/LLM sem alterar a lógica central do gateway.

### Dashboard React

- **Visão Geral**: estado atual dos breakers e último resultado.
- **Serviços Testados**: catálogo de componentes e serviços externos registrados.
- **Simulador**: envia requisições normais, simula erro/timeout, testa operação crítica e reseta breaker.
- **Métricas e Histórico**: P95 por estado, taxa de fallback, rejeições/erros e timeline de transições.
- **Doação**: aba para apoiar o projeto via Pix, com chave, valor opcional, QR Code e código Pix Copia e Cola.
- **Polling**: atualização automática do status do breaker a cada 3 segundos (TanStack Query).

## API do Gateway

### Endpoints principais

| Método | Endpoint | Descrição |
|---|---|---|
| `GET` | `/health` | Health check do gateway. |
| `POST` | `/api/proxy` | Executa a requisição com resiliência/fallback. |
| `GET` | `/api/breaker/status` | Retorna estado do breaker. Aceita `?service=<id>`. |
| `POST` | `/api/breaker/reset` | Reseta o breaker de um serviço (`{ "service": "..." }`). |
| `GET` | `/api/services` | Lista catálogo fixo + serviços externos registrados. |
| `POST` | `/api/services/register` | Registra serviço externo dinâmico. |
| `GET` | `/api/services/registered` | Lista apenas serviços externos registrados. |
| `POST` | `/api/services/remove` | Remove serviço externo registrado (`{ "id": "..." }`). |

### `POST /api/proxy`

**Request body**

```json
{
  "service": "service-a",
  "operation_type": "read",
  "payload": { "category": "catalog", "page": 1 },
  "simulate": "error"
}
```

- `service` (obrigatório): identificador do serviço.
- `operation_type` (obrigatório): ex.: `read`, `write`, `payment`.
- `payload` (opcional): dados enviados ao serviço primário/externo.
- `simulate` (opcional): `none | error | timeout`. Usado pelo dashboard para demonstrar falhas.

**Headers de resposta**

- `X-Breaker-State: CLOSED | OPEN | HALF_OPEN`
- `X-Fallback-Strategy: primary | direct_fallback | semantic_fallback | static`
- `X-Cache: HIT | MISS`

### Registro de serviço externo

`POST /api/services/register`

```json
{
  "id": "api-cep",
  "name": "API de CEP",
  "url": "https://example.com/api",
  "method": "GET",
  "description": "API externa para teste"
}
```

Serviços externos registrados passam a ser roteáveis pelo `POST /api/proxy` usando o `id` informado.

## API de Fallback Semântico

### `POST /fallback/decide`

**Request**

```json
{
  "service": "service-a",
  "operation_type": "read",
  "payload_preview": { "category": "catalog" },
  "error_type": "timeout"
}
```

**Response**

```json
{
  "strategy": "direct_fallback",
  "target": "service_b",
  "reason": "Timeout no primário; operação elegível para provider secundário."
}
```

### Regras implementadas

- `operation_type == "write"` ou `"payment"` → **reject**.
- `error_type == "timeout"` → **direct_fallback** para `service_b` (quando elegível).
- `operation_type == "read"` não crítica → **degraded_response**.
- Caso não haja estratégia segura → **reject**.

## Configuração (Variáveis de Ambiente)

### Gateway Node (`gateway-node/.env.example`)

| Variável | Padrão | Descrição |
|---|---:|---|
| `PORT` | `3000` | Porta HTTP do gateway. |
| `REDIS_URL` | `redis://localhost:6379` | URL do Redis. |
| `PRIMARY_SERVICE_URL` | `http://localhost:4001` | Serviço primário padrão (`/process`). |
| `FALLBACK_SERVICE_URL` | `http://localhost:4002` | Serviço de fallback direto (`/process`). |
| `SEMANTIC_FALLBACK_URL` | `http://localhost:8000` | URL do serviço FastAPI. |
| `SEMANTIC_TIMEOUT_MS` | `500` | Timeout da decisão semântica. |
| `REDIS_FAIL_MODE` | `fail-open` | Comportamento se Redis falhar: `fail-open` ou `fail-closed`. |
| `BREAKER_TIMEOUT_MS` | `3000` | Timeout da chamada primária no Opossum. |
| `BREAKER_ERROR_THRESHOLD_PERCENTAGE` | `50` | Percentual de erro para abrir breaker (Opossum). |
| `BREAKER_RESET_TIMEOUT_MS` | `15000` | Tempo para transição OPEN → HALF_OPEN. |
| `BREAKER_VOLUME_THRESHOLD` | `5` | Volume mínimo para avaliação. |
| `FALLBACK_CACHE_TTL_SECONDS` | `300` | TTL do cache de fallback degradado. |

### Dashboard (`dashboard/.env.example`)

| Variável | Padrão | Descrição |
|---|---|---|
| `VITE_API_BASE` | `http://localhost:3000` | URL base da API do gateway. |

## Como Executar Localmente

### Pré-requisitos

- Node.js 20+
- Python 3.11+
- Redis 7+ (ou Docker)

### Opção A: Execução manual (desenvolvimento)

#### 1) Redis

```bash
docker run --rm -p 6379:6379 redis:7-alpine redis-server --appendonly yes
```

#### 2) Fallback Python

```bash
cd fallback-python
python -m venv .venv
# Windows: .venv\Scripts\activate
# Linux/macOS: source .venv/bin/activate
pip install -r requirements.txt
uvicorn app.main:app --reload --port 8000
```

#### 3) Gateway Node

```bash
cd gateway-node
cp .env.example .env
npm install
npm run dev
```

#### 4) Dashboard

```bash
cd dashboard
cp .env.example .env
npm install
npm run dev
```

Acesse: `http://localhost:5173`

> O simulador do dashboard usa o campo `simulate` no `POST /api/proxy` para forçar falhas/timeout no primário, permitindo demonstrar o breaker sem depender de um serviço primário real.

### Opção B: Docker Compose

O repositório inclui `docker-compose.yml` com Redis, fallback Python, gateway Node e dashboard.

```bash
docker compose up --build
```

Serviços expostos:

- Dashboard: `http://localhost:5173`
- Gateway: `http://localhost:3000`
- Fallback Python: `http://localhost:8000`
- Redis: `localhost:6379`

> No `docker-compose.yml`, o gateway aponta `PRIMARY_SERVICE_URL` e `FALLBACK_SERVICE_URL` para `primary-mock`/`fallback-mock`. Esses mocks não estão definidos no compose atual; para demonstração completa, use o simulador (`simulate`) ou registre/suba serviços compatíveis com o contrato esperado.

## Testes

### Node (breaker)

```bash
cd gateway-node
npm install
npm test
```

Cobre:

- breaker abre após falhas consecutivas atingirem threshold;
- estado persiste no Redis (instância diferente lendo o mesmo store);
- reset volta para `CLOSED`.

### Python (fallback semântico)

```bash
cd fallback-python
pip install -r requirements.txt
pytest -q
```

Cobre:

- leitura não crítica → `degraded_response`;
- escrita/pagamento → `reject`;
- timeout em operação elegível → `direct_fallback`.

## Redis: Schema de Chaves

```text
breaker:{service}:state          → "CLOSED" | "OPEN" | "HALF_OPEN"
breaker:{service}:failures       → contador (INCR com TTL de janela)
breaker:{service}:last_failure   → timestamp
breaker:{service}:opened_at      → timestamp (cooldown/half-open)
fallback_cache:{hash}            → resposta degradada (TTL configurável)
```

## Kubernetes

Manifests em `k8s/`:

- `configmap.yaml` — variáveis de ambiente do gateway e do fallback Python.
- `redis.yaml` — StatefulSet com AOF + PVC + Service.
- `gateway-node.yaml` — Deployment (2 réplicas), Service e HPA.
- `fallback-python.yaml` — Deployment, Service e HPA.

Aplicar:

```bash
kubectl apply -f k8s/configmap.yaml
kubectl apply -f k8s/redis.yaml
kubectl apply -f k8s/fallback-python.yaml
kubectl apply -f k8s/gateway-node.yaml
```

Observações:

- O gateway espera a imagem `your-registry/guardrail-ai-gateway:latest`.
- O fallback espera a imagem `your-registry/guardrail-ai-fallback:latest`.
- Service discovery interno: Node → Python via `http://fallback-python:8000` (`SEMANTIC_FALLBACK_URL`).
- Os HPAs atuais usam CPU; para latência/RPS, use métricas customizadas (ex.: Prometheus Adapter).

## Decisões de Arquitetura

### Por que Node.js para o gateway?

- **I/O-bound**: gateway faz muitas chamadas HTTP e orquestra respostas; o event loop do Node é eficiente.
- **Ecossistema**: Opossum é uma opção madura para circuit breaker.
- **Produtividade**: TypeScript no gateway e no frontend facilita contratos e manutenção.

### Por que Python para a decisão de fallback?

- **Ecossistema de IA/ML**: facilita evolução para modelos reais.
- **Separação de responsabilidade**: gateway mantém baixa latência; inteligência evolui isoladamente.
- **Blast radius menor**: mudanças na decisão semântica não exigem alterar o proxy central.

### Por que Redis para estado compartilhado?

- **Baixa latência**: adequado ao caminho crítico do gateway.
- **Atomicidade**: `INCR`, `SET NX`, TTL e operações simples permitem coordenação entre réplicas.
- **Estado canônico**: o breaker sobrevive a restart de uma réplica do gateway.

## Trade-offs

### Fallback semântico adiciona latência — quando vale a pena?

- **Custo**: chamada extra ao Python (timeout curto de 500ms por padrão).
- **Vale a pena quando**: a operação é degradável, o impacto de erro ao usuário é alto ou existe provider alternativo.
- **Mitigação**: timeout agressivo, cache de respostas degradadas e fallback estático se o Python falhar.

### Fail-open vs fail-closed no Redis

- **Default: `fail-open`** (`REDIS_FAIL_MODE`).
- **Fail-open**: prioriza disponibilidade; usa estado em memória local se Redis ficar indisponível (pode perder consistência global temporária).
- **Fail-closed**: prioriza segurança; se o estado canônico não estiver disponível, falhas de Redis podem bloquear o fluxo protegido.

### Consistência do breaker distribuído

- Opossum mantém estado local por processo; Redis mantém estado canônico compartilhado.
- O gateway sincroniza transições e consulta Redis antes de chamar o primário.
- Em cenários extremos, pode haver janela curta de divergência. Para consistência mais forte, pode-se mover a decisão para Lua/Redis ou usar estratégia distribuída dedicada.

## Limitações Conhecidas

- **Sem autenticação/autorização completa**: endpoints expostos para demo; produção exigiria authn/authz, rate limit e hardening.
- **Sem observabilidade completa (OpenTelemetry)**: há logs e headers, mas faltam traces distribuídos, métricas Prometheus e dashboards Grafana.
- **Modelo de IA simplificado**: decisão semântica atual é baseada em regras determinísticas.
- **Sem idempotência/transactional outbox**: operações de escrita rejeitadas não entram em fila de retry segura.
- **HPA por latência/RPS não configurado**: manifests usam CPU.
- **Mocks primário/fallback não incluídos no compose**: o fluxo pode ser demonstrado com `simulate` ou registrando serviços compatíveis.

## Roteiro de Demonstração

1. Enviar requisição normal no dashboard (`read`) — resposta `primary`, `X-Breaker-State: CLOSED`.
2. Clicar 5x em **Simular erro** — contador sobe e breaker transita para `OPEN`.
3. Enviar nova requisição — gateway não chama primário; consulta Python; retorna `degraded_response`/`direct_fallback` conforme contexto, com headers `X-Fallback-Strategy` e `X-Cache`.
4. Aguardar cooldown (15s) — breaker vai para `HALF_OPEN`; sucesso fecha.
5. Clicar **Reiniciar proteção** para voltar ao estado inicial.

## Doação

O dashboard inclui uma aba **Doação** para apoiar o projeto via Pix.

- **Chave Pix**: `caioreisalvarenga@gmail.com`
- **Valor**: qualquer valor (opcional; pode deixar em branco para valor livre)
- **Recursos**: copiar chave, gerar/copiar código Pix Copia e Cola e escanear QR Code

## Critérios de Aceitação (Checklist)

- [x] **Breaker funciona**: abre após falhas consecutivas; em `OPEN` não chama primário.
- [x] **Fallback semântico acionado**: Node chama Python e retorna estratégia válida com `X-Fallback-Strategy`.
- [x] **Estado persiste entre réplicas**: estado canônico no Redis; teste cobre leitura por outra instância do store.
- [x] **Redis resiliente**: fallback em memória com modo configurável `fail-open`/`fail-closed` e log de evento.
- [x] **Testes mínimos**: breaker abre, fallback semântico correto, estado persiste no Redis.
- [x] **Headers de observabilidade**: `X-Breaker-State`, `X-Fallback-Strategy`, `X-Cache`.
- [x] **K8s**: Deployments separados, Redis StatefulSet com AOF, ConfigMap e HPAs.
- [x] **Docker Compose**: ambiente local multi-serviço com Redis, fallback, gateway e dashboard.
