import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import QRCode from "react-qr-code";
import {
  fetchBreakerStatus,
  fetchServices,
  registerService,
  removeService,
  resetBreaker,
  sendProxyRequest,
  type BreakerSnapshot,
  type ProxyResponse,
  type ServiceInfo,
} from "./api";
import { generatePixPayload } from "./pix";

type View = "visao-geral" | "servicos" | "simulador" | "metricas" | "doacao";

type Transition = {
  service: string;
  from: string;
  to: string;
  at: string;
  reason: string;
};

type MetricEvent = {
  at: number;
  latencyMs: number;
  breakerState: string;
  fallbackStrategy: string;
  status: number;
};

const MENU: { id: View; label: string; desc: string }[] = [
  { id: "visao-geral", label: "Visão Geral", desc: "Entenda o que está acontecendo" },
  { id: "servicos", label: "Serviços Testados", desc: "Quem participa do teste" },
  { id: "simulador", label: "Simulador", desc: "Teste falhas com um clique" },
  { id: "metricas", label: "Métricas e Histórico", desc: "Resultados e mudanças" },
  { id: "doacao", label: "Doação", desc: "Apoie o projeto via Pix" },
];

function stateLabel(state: string) {
  if (state === "CLOSED") return { text: "Saudável", color: "bg-green-500/20 text-green-300 border-green-500/40", dot: "bg-green-400" };
  if (state === "OPEN") return { text: "Em proteção", color: "bg-red-500/20 text-red-300 border-red-500/40", dot: "bg-red-400" };
  return { text: "Testando recuperação", color: "bg-yellow-500/20 text-yellow-300 border-yellow-500/40", dot: "bg-yellow-400" };
}

function strategyLabel(strategy: string) {
  const map: Record<string, string> = {
    primary: "Resposta normal do serviço principal",
    direct_fallback: "Redirecionado para serviço alternativo",
    semantic_fallback: "Resposta inteligente/degradada pela IA",
    static: "Resposta de segurança (serviço indisponível)",
  };
  return map[strategy] || strategy || "—";
}

function p95(values: number[]) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.ceil(0.95 * sorted.length) - 1);
  return sorted[idx];
}

export default function App() {
  const [view, setView] = useState<View>("visao-geral");
  const [history, setHistory] = useState<Transition[]>([]);
  const [metrics, setMetrics] = useState<MetricEvent[]>([]);
  const [lastResponse, setLastResponse] = useState<ProxyResponse | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [selectedService, setSelectedService] = useState("service-a");
  const prevRef = useRef<Record<string, BreakerSnapshot>>({});

  const statusQuery = useQuery({ queryKey: ["breaker-status"], queryFn: fetchBreakerStatus, refetchInterval: 3000 });
  const servicesQuery = useQuery({ queryKey: ["services"], queryFn: fetchServices });

  useEffect(() => {
    const snapshots = statusQuery.data ?? [];
    for (const snap of snapshots) {
      const prev = prevRef.current[snap.service];
      if (prev && prev.state !== snap.state) {
        setHistory((h) => [
          {
            service: snap.service,
            from: prev.state,
            to: snap.state,
            at: new Date().toLocaleTimeString(),
            reason: snap.state === "OPEN" ? "Muitas falhas seguidas" : snap.state === "HALF_OPEN" ? "Tempo de espera acabou, testando recuperação" : "Serviço voltou ao normal",
          },
          ...h,
        ].slice(0, 20));
      }
      prevRef.current[snap.service] = snap;
    }
  }, [statusQuery.data]);

  const metricSummary = useMemo(() => {
    const byState: Record<string, number[]> = {};
    let fallbackCount = 0;
    let rejected = 0;
    for (const m of metrics) {
      const key = m.breakerState || "UNKNOWN";
      byState[key] = byState[key] ?? [];
      byState[key].push(m.latencyMs);
      if (m.fallbackStrategy && m.fallbackStrategy !== "primary") fallbackCount++;
      if (m.status >= 400) rejected++;
    }
    return {
      p95ByState: Object.entries(byState).map(([state, vals]) => ({ state, p95: p95(vals) })),
      fallbackRate: metrics.length ? (fallbackCount / metrics.length) * 100 : 0,
      rejected,
      total: metrics.length,
    };
  }, [metrics]);

  async function runRequest(simulate: "none" | "error" | "timeout", operation_type = "read") {
    setBusy(`${simulate}:${operation_type}`);
    try {
      const res = await sendProxyRequest({
        service: selectedService,
        operation_type,
        payload: { category: "catalog", page: 1, query: "status" },
        simulate,
      });
      setLastResponse(res);
      setMetrics((m) => [...m, {
        at: Date.now(),
        latencyMs: res.latencyMs,
        breakerState: res.headers["X-Breaker-State"] || "UNKNOWN",
        fallbackStrategy: res.headers["X-Fallback-Strategy"] || "unknown",
        status: res.status,
      }].slice(-200));
      await statusQuery.refetch();
    } finally {
      setBusy(null);
    }
  }

  async function handleReset() {
    setBusy("reset");
    try { await resetBreaker(selectedService); await statusQuery.refetch(); }
    finally { setBusy(null); }
  }

  async function handleRegister(input: { id: string; name: string; url: string; method: "GET" | "POST"; description?: string }) {
    setBusy("register");
    try {
      await registerService(input);
      setSelectedService(input.id);
      await Promise.all([servicesQuery.refetch(), statusQuery.refetch()]);
    } finally {
      setBusy(null);
    }
  }

  async function handleRemove(id: string) {
    setBusy(`remove:${id}`);
    try {
      await removeService(id);
      if (selectedService === id) setSelectedService("service-a");
      await Promise.all([servicesQuery.refetch(), statusQuery.refetch()]);
    } finally {
      setBusy(null);
    }
  }

  const snapshots = statusQuery.data ?? [];

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <div className="max-w-7xl mx-auto p-4 md:p-6">
        <header className="mb-6">
          <h1 className="text-3xl font-bold">Guardrail AI</h1>
          <p className="text-slate-400 mt-1">Painel simples para entender como o sistema protege suas requisições quando um serviço falha.</p>
        </header>

        <div className="grid md:grid-cols-[240px_1fr] gap-6">
          <nav className="bg-slate-900/60 border border-slate-800 rounded-xl p-3 h-fit">
            <div className="text-xs uppercase tracking-wide text-slate-500 px-2 mb-2">Menu</div>
            <div className="flex md:flex-col gap-2 overflow-auto">
              {MENU.map((item) => (
                <button
                  key={item.id}
                  onClick={() => setView(item.id)}
                  className={`text-left px-3 py-2 rounded-lg border transition min-w-[170px] md:min-w-0 ${view === item.id ? "bg-cyan-500/15 border-cyan-400/40 text-cyan-200" : "bg-slate-950/40 border-slate-800 text-slate-300 hover:border-slate-600"}`}
                >
                  <div className="font-medium">{item.label}</div>
                  <div className="text-xs text-slate-500">{item.desc}</div>
                </button>
              ))}
            </div>
          </nav>

          <main className="space-y-6">
            {view === "visao-geral" && <VisaoGeral snapshots={snapshots} lastResponse={lastResponse} />}
            {view === "servicos" && <ServicosTestados services={servicesQuery.data ?? []} snapshots={snapshots} busy={busy} onRegister={handleRegister} onRemove={handleRemove} onSelect={(id) => { setSelectedService(id); setView("simulador"); }} />}
            {view === "simulador" && <Simulador busy={busy} lastResponse={lastResponse} onRun={runRequest} onReset={handleReset} services={servicesQuery.data ?? []} selectedService={selectedService} onSelectService={setSelectedService} onRegister={handleRegister} />}
            {view === "metricas" && <MetricasHistorico metricSummary={metricSummary} history={history} />}
            {view === "doacao" && <Doacao />}
          </main>
        </div>
      </div>
    </div>
  );
}

function VisaoGeral({ snapshots, lastResponse }: { snapshots: BreakerSnapshot[]; lastResponse: ProxyResponse | null }) {
  return (
    <>
      <section className="bg-slate-900/60 border border-slate-800 rounded-xl p-5">
        <h2 className="text-xl font-semibold mb-2">O que este painel mostra?</h2>
        <p className="text-slate-300 text-sm leading-relaxed">
          Imagine que seu sistema depende de outro serviço. Se esse serviço começa a falhar, o Guardrail AI entra em ação:
          ele <b>protege</b> o sistema, evita insistir no serviço com problema e tenta devolver a <b>melhor resposta possível</b>.
        </p>
        <div className="grid sm:grid-cols-3 gap-3 mt-4 text-sm">
          <div className="bg-slate-950 border border-slate-800 rounded-lg p-3"><div className="text-green-300 font-medium">Saudável</div><div className="text-slate-400">Tudo funcionando normal.</div></div>
          <div className="bg-slate-950 border border-slate-800 rounded-lg p-3"><div className="text-red-300 font-medium">Em proteção</div><div className="text-slate-400">Muitas falhas: o sistema evita chamar o serviço com problema.</div></div>
          <div className="bg-slate-950 border border-slate-800 rounded-lg p-3"><div className="text-yellow-300 font-medium">Testando recuperação</div><div className="text-slate-400">Depois de um tempo, testa se o serviço voltou.</div></div>
        </div>
      </section>

      <section className="grid md:grid-cols-2 gap-4">
        {snapshots.map((snap) => {
          const st = stateLabel(snap.state);
          return (
            <div key={snap.service} className={`border rounded-xl p-5 ${st.color}`}>
              <div className="flex items-center justify-between mb-2">
                <h3 className="text-lg font-semibold text-white">{snap.service}</h3>
                <span className="text-xs font-bold px-2 py-1 rounded border border-current">{st.text}</span>
              </div>
              <p className="text-sm text-slate-200 mb-3">Estado técnico: {snap.state} • Falhas registradas: {snap.failures}</p>
              <div className="text-xs text-slate-300">Última falha: {snap.lastFailureTime ? new Date(snap.lastFailureTime).toLocaleTimeString() : "nenhuma"}</div>
            </div>
          );
        })}
      </section>

      {lastResponse && (
        <section className="bg-slate-900/60 border border-slate-800 rounded-xl p-5">
          <h2 className="text-lg font-semibold mb-2">Último resultado</h2>
          <p className="text-slate-300 text-sm"><b>O que aconteceu:</b> {strategyLabel(lastResponse.headers["X-Fallback-Strategy"])}</p>
          <p className="text-slate-400 text-sm">Estado: {stateLabel(lastResponse.headers["X-Breaker-State"] || "CLOSED").text} • Tempo: {lastResponse.latencyMs.toFixed(0)}ms • Cache: {lastResponse.headers["X-Cache"] || "—"}</p>
        </section>
      )}
    </>
  );
}

function ServicosTestados({ services, snapshots, busy, onRegister, onRemove, onSelect }: { services: ServiceInfo[]; snapshots: BreakerSnapshot[]; busy: string | null; onRegister: (input: { id: string; name: string; url: string; method: "GET" | "POST"; description?: string }) => Promise<void>; onRemove: (id: string) => Promise<void>; onSelect: (id: string) => void }) {
  const byId = new Map(snapshots.map((s) => [s.service, s]));
  return (
    <section className="space-y-6">
      <div className="bg-slate-900/60 border border-slate-800 rounded-xl p-5">
        <h2 className="text-xl font-semibold mb-2">Serviços testados</h2>
        <p className="text-slate-400 text-sm mb-4">Veja os componentes do sistema e também adicione APIs externas para testar dinamicamente.</p>
        <div className="grid md:grid-cols-2 gap-4">
          {services.map((svc) => {
            const snap = byId.get(svc.id);
            const st = snap ? stateLabel(snap.state) : null;
            return (
              <div key={svc.id} className="bg-slate-950 border border-slate-800 rounded-xl p-4">
                <div className="flex items-center justify-between gap-2 mb-1">
                  <h3 className="font-semibold text-white">{svc.name}</h3>
                  <span className="text-xs px-2 py-1 rounded bg-slate-800 text-slate-300">{svc.type}</span>
                </div>
                <p className="text-sm text-slate-400 mb-2">{svc.description}</p>
                {svc.url && <p className="text-xs text-cyan-300 mb-2 break-all">{svc.method ?? "GET"} {svc.url}</p>}
                {st && <div className={`inline-flex items-center gap-2 text-xs px-2 py-1 rounded border mb-3 ${st.color}`}><span className={`w-2 h-2 rounded-full ${st.dot}`} />{st.text}</div>}
                <div className="text-xs text-slate-500 mb-3"><span className="text-slate-400">Testado por:</span> {svc.testedBy.join(", ")}</div>
                <div className="flex gap-2">
                  <button onClick={() => onSelect(svc.id)} className="text-xs px-3 py-1.5 rounded bg-cyan-600/20 border border-cyan-500/40 hover:bg-cyan-600/30">Testar no simulador</button>
                  {svc.dynamic && <button disabled={busy === `remove:${svc.id}`} onClick={() => onRemove(svc.id)} className="text-xs px-3 py-1.5 rounded bg-red-600/20 border border-red-500/40 hover:bg-red-600/30 disabled:opacity-50">Remover</button>}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <RegisterServiceForm busy={busy} onRegister={onRegister} />
    </section>
  );
}

function RegisterServiceForm({ busy, onRegister, compact }: { busy: string | null; onRegister: (input: { id: string; name: string; url: string; method: "GET" | "POST"; description?: string }) => Promise<void>; compact?: boolean }) {
  const [form, setForm] = useState({ id: "", name: "", url: "", method: "GET" as "GET" | "POST", description: "" });
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null); setOk(false);
    try {
      const id = form.id.trim() || form.name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
      if (!id || !form.url.trim()) { setError("Informe pelo menos URL e nome/id."); return; }
      await onRegister({ id, name: form.name.trim() || id, url: form.url.trim(), method: form.method, description: form.description.trim() || undefined });
      setForm({ id: "", name: "", url: "", method: "GET", description: "" });
      setOk(true);
    } catch (err) { setError((err as Error).message); }
  }

  return (
    <div className={compact ? "" : "bg-slate-900/60 border border-slate-800 rounded-xl p-5"}>
      <h3 className="text-lg font-semibold mb-2">Adicionar serviço externo para teste</h3>
      <p className="text-slate-400 text-sm mb-4">Cadastre uma API externa (URL) para testar no simulador com circuit breaker e fallback.</p>
      <form onSubmit={submit} className="grid md:grid-cols-2 gap-3">
        <input className="bg-slate-950 border border-slate-700 rounded px-3 py-2 text-sm" placeholder="Nome (ex: API de CEP)" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        <input className="bg-slate-950 border border-slate-700 rounded px-3 py-2 text-sm" placeholder="ID (ex: api-cep)" value={form.id} onChange={(e) => setForm({ ...form, id: e.target.value })} />
        <input className="bg-slate-950 border border-slate-700 rounded px-3 py-2 text-sm md:col-span-2" placeholder="URL (https://...)" value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} />
        <select className="bg-slate-950 border border-slate-700 rounded px-3 py-2 text-sm" value={form.method} onChange={(e) => setForm({ ...form, method: e.target.value as "GET" | "POST" })}>
          <option value="GET">GET</option>
          <option value="POST">POST</option>
        </select>
        <input className="bg-slate-950 border border-slate-700 rounded px-3 py-2 text-sm" placeholder="Descrição (opcional)" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
        <div className="md:col-span-2 flex items-center gap-3">
          <button disabled={busy === "register"} type="submit" className="px-4 py-2 rounded bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-sm font-medium">Adicionar serviço</button>
          {error && <span className="text-sm text-red-300">{error}</span>}
          {ok && <span className="text-sm text-green-300">Serviço adicionado. Selecione-o acima para testar.</span>}
        </div>
      </form>
    </div>
  );
}

function Simulador({ busy, lastResponse, onRun, onReset, services, selectedService, onSelectService, onRegister }: { busy: string | null; lastResponse: ProxyResponse | null; onRun: (s: "none" | "error" | "timeout", op?: string) => void; onReset: () => void; services: ServiceInfo[]; selectedService: string; onSelectService: (id: string) => void; onRegister: (input: { id: string; name: string; url: string; method: "GET" | "POST"; description?: string }) => Promise<void> }) {
  const selected = services.find((s) => s.id === selectedService);
  return (
    <section className="space-y-6">
      <div className="bg-slate-900/60 border border-slate-800 rounded-xl p-5">
        <h2 className="text-xl font-semibold mb-2">Simulador</h2>
        <p className="text-slate-400 text-sm mb-4">Escolha um serviço e use os botões para simular situações. Não precisa saber programação.</p>

        <div className="mb-4">
          <label className="block text-sm text-slate-300 mb-1">Serviço sendo testado</label>
          <select className="bg-slate-950 border border-slate-700 rounded px-3 py-2 text-sm w-full md:w-auto" value={selectedService} onChange={(e) => onSelectService(e.target.value)}>
            {services.map((s) => <option key={s.id} value={s.id}>{s.name} ({s.id})</option>)}
          </select>
          {selected?.url && <p className="text-xs text-cyan-300 mt-2 break-all">URL externa: {selected.method ?? "GET"} {selected.url}</p>}
        </div>
        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3 mb-4">
          <ActionButton disabled={!!busy} onClick={() => onRun("none", "read")} title="Requisição normal" desc="Simula um pedido que dá certo." color="green" />
          <ActionButton disabled={!!busy} onClick={() => onRun("error", "read")} title="Simular erro" desc="Simula falha no serviço principal. Repita 5x para ativar a proteção." color="red" />
          <ActionButton disabled={!!busy} onClick={() => onRun("timeout", "read")} title="Simular demora" desc="Simula o serviço principal demorando demais." color="orange" />
          <ActionButton disabled={!!busy} onClick={() => onRun("error", "payment")} title="Erro em pagamento" desc="Operação crítica: o sistema deve rejeitar com segurança." color="fuchsia" />
          <ActionButton disabled={!!busy} onClick={onReset} title="Reiniciar proteção" desc="Volta o sistema ao estado saudável." color="slate" />
        </div>

        {lastResponse && (
          <div className="bg-slate-950 border border-slate-800 rounded-xl p-4">
            <h3 className="font-semibold mb-2">Resultado do teste</h3>
            <div className="grid sm:grid-cols-2 gap-2 text-sm mb-3">
              <Info label="Resultado" value={lastResponse.status < 400 ? "Sucesso / resposta entregue" : "Rejeitado com segurança"} />
              <Info label="Tempo" value={`${lastResponse.latencyMs.toFixed(0)} ms`} />
              <Info label="Estado da proteção" value={stateLabel(lastResponse.headers["X-Breaker-State"] || "CLOSED").text} />
              <Info label="Estratégia usada" value={strategyLabel(lastResponse.headers["X-Fallback-Strategy"])} />
              <Info label="Veio do cache?" value={lastResponse.headers["X-Cache"] === "HIT" ? "Sim" : "Não"} />
            </div>
            <details className="text-xs text-slate-400">
              <summary className="cursor-pointer hover:text-slate-200">Ver detalhes técnicos (opcional)</summary>
              <pre className="mt-2 overflow-auto bg-black/30 p-3 rounded">{JSON.stringify({ headers: lastResponse.headers, body: lastResponse.body }, null, 2)}</pre>
            </details>
          </div>
        )}
      </div>

      <RegisterServiceForm busy={busy} onRegister={onRegister} />
    </section>
  );
}

function MetricasHistorico({ metricSummary, history }: { metricSummary: { total: number; fallbackRate: number; rejected: number; p95ByState: { state: string; p95: number }[] }; history: Transition[] }) {
  return (
    <>
      <section className="bg-slate-900/60 border border-slate-800 rounded-xl p-5">
        <h2 className="text-xl font-semibold mb-4">Métricas</h2>
        <div className="grid sm:grid-cols-3 gap-3 mb-4">
          <InfoCard label="Testes realizados" value={String(metricSummary.total)} />
          <InfoCard label="Vezes que o fallback ajudou" value={`${metricSummary.fallbackRate.toFixed(0)}%`} />
          <InfoCard label="Rejeições/erros seguros" value={String(metricSummary.rejected)} />
        </div>
        <h3 className="text-sm font-semibold text-slate-300 mb-2">Tempo de resposta (P95) por estado</h3>
        <div className="space-y-2">
          {metricSummary.p95ByState.length === 0 && <div className="text-sm text-slate-500">Ainda sem dados. Faça testes no Simulador.</div>}
          {metricSummary.p95ByState.map((item) => (
            <div key={item.state} className="flex items-center justify-between bg-slate-950 border border-slate-800 rounded px-3 py-2 text-sm">
              <span>{stateLabel(item.state === "UNKNOWN" ? "CLOSED" : item.state).text} <span className="text-slate-500">({item.state})</span></span>
              <span className="font-mono">{item.p95.toFixed(0)} ms</span>
            </div>
          ))}
        </div>
      </section>

      <section className="bg-slate-900/60 border border-slate-800 rounded-xl p-5">
        <h2 className="text-xl font-semibold mb-4">Histórico de mudanças</h2>
        <div className="space-y-2">
          {history.length === 0 && <div className="text-sm text-slate-500">Nenhuma mudança ainda. Simule falhas para ver o estado mudar.</div>}
          {history.map((t, i) => (
            <div key={i} className="flex flex-wrap items-center gap-2 text-sm border-l-2 border-slate-700 pl-3 py-1">
              <span className="text-slate-500 w-20 shrink-0">{t.at}</span>
              <span className="font-medium text-white">{t.service}</span>
              <span className="text-slate-400">{stateLabel(t.from).text}</span>
              <span className="text-slate-500">→</span>
              <span className="font-medium">{stateLabel(t.to).text}</span>
              <span className="text-slate-500">— {t.reason}</span>
            </div>
          ))}
        </div>
      </section>
    </>
  );
}

function Doacao() {
  const pixKey = "caioreisalvarenga@gmail.com";
  const [amount, setAmount] = useState("");
  const [copied, setCopied] = useState<"key" | "payload" | null>(null);

  const parsedAmount = useMemo(() => {
    const normalized = amount.replace(",", ".").trim();
    if (!normalized) return undefined;
    const value = Number(normalized);
    return Number.isFinite(value) && value > 0 ? value : undefined;
  }, [amount]);

  const pixPayload = useMemo(
    () =>
      generatePixPayload({
        key: pixKey,
        name: "CAIO REIS ALVARENGA",
        city: "SAO PAULO",
        amount: parsedAmount,
        txid: "GUARDRAILAI",
        description: "DOACAO GUARDRAIL AI",
      }),
    [parsedAmount],
  );

  async function copyText(text: string, type: "key" | "payload") {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const area = document.createElement("textarea");
      area.value = text;
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.appendChild(area);
      area.select();
      document.execCommand("copy");
      document.body.removeChild(area);
    }
    setCopied(type);
    setTimeout(() => setCopied((current) => (current === type ? null : current)), 2000);
  }

  return (
    <section className="space-y-6">
      <div className="bg-slate-900/60 border border-slate-800 rounded-xl p-5">
        <h2 className="text-xl font-semibold mb-2">Apoie o projeto</h2>
        <p className="text-slate-400 text-sm">
          Se o Guardrail AI foi útil para você, pode fazer uma doação de qualquer valor via Pix.
          Basta usar a chave abaixo ou escanear o QR Code.
        </p>
      </div>

      <div className="grid lg:grid-cols-[1fr_280px] gap-6">
        <div className="bg-slate-900/60 border border-slate-800 rounded-xl p-5 space-y-4">
          <div>
            <div className="text-xs uppercase tracking-wide text-slate-500 mb-1">Chave Pix</div>
            <div className="flex flex-col sm:flex-row gap-2">
              <div className="flex-1 bg-slate-950 border border-slate-700 rounded px-3 py-2 text-sm font-mono break-all">
                {pixKey}
              </div>
              <button
                onClick={() => copyText(pixKey, "key")}
                className="px-4 py-2 rounded bg-cyan-600 hover:bg-cyan-500 text-sm font-medium"
              >
                {copied === "key" ? "Chave copiada!" : "Copiar chave"}
              </button>
            </div>
          </div>

          <div>
            <label className="block text-xs uppercase tracking-wide text-slate-500 mb-1" htmlFor="pix-amount">
              Valor da doação (opcional)
            </label>
            <div className="flex items-center gap-2">
              <span className="text-slate-400 text-sm">R$</span>
              <input
                id="pix-amount"
                inputMode="decimal"
                className="w-40 bg-slate-950 border border-slate-700 rounded px-3 py-2 text-sm"
                placeholder="Qualquer valor"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
              />
              {amount && !parsedAmount && <span className="text-xs text-red-300">Informe um valor válido.</span>}
            </div>
            <p className="text-xs text-slate-500 mt-2">
              Deixe em branco para gerar um QR Code sem valor fixo.
            </p>
          </div>

          <div>
            <div className="text-xs uppercase tracking-wide text-slate-500 mb-1">Pix Copia e Cola</div>
            <textarea
              readOnly
              value={pixPayload}
              className="w-full h-28 bg-slate-950 border border-slate-700 rounded px-3 py-2 text-xs font-mono text-slate-300"
            />
            <div className="mt-2 flex items-center gap-3">
              <button
                onClick={() => copyText(pixPayload, "payload")}
                className="px-4 py-2 rounded bg-green-600/20 border border-green-500/40 hover:bg-green-600/30 text-sm font-medium"
              >
                {copied === "payload" ? "Código copiado!" : "Copiar código Pix"}
              </button>
              <span className="text-xs text-slate-500">Cole no app do seu banco na opção Pix Copia e Cola.</span>
            </div>
          </div>
        </div>

        <div className="bg-slate-900/60 border border-slate-800 rounded-xl p-5 flex flex-col items-center justify-center">
          <div className="bg-white p-3 rounded-lg">
            <QRCode value={pixPayload} size={200} />
          </div>
          <div className="mt-3 text-sm text-slate-300 text-center">Escaneie com o app do banco</div>
          <div className="text-xs text-slate-500 text-center mt-1">
            {parsedAmount ? `Valor: R$ ${parsedAmount.toFixed(2)}` : "Valor livre"}
          </div>
        </div>
      </div>
    </section>
  );
}

function ActionButton({ disabled, onClick, title, desc, color }: { disabled?: boolean; onClick: () => void; title: string; desc: string; color: "green" | "red" | "orange" | "fuchsia" | "slate" }) {
  const colors = {
    green: "bg-green-600/20 border-green-500/40 hover:bg-green-600/30",
    red: "bg-red-600/20 border-red-500/40 hover:bg-red-600/30",
    orange: "bg-orange-600/20 border-orange-500/40 hover:bg-orange-600/30",
    fuchsia: "bg-fuchsia-600/20 border-fuchsia-500/40 hover:bg-fuchsia-600/30",
    slate: "bg-slate-700/30 border-slate-600/40 hover:bg-slate-700/50",
  } as const;
  return (
    <button disabled={disabled} onClick={onClick} className={`text-left p-3 rounded-lg border disabled:opacity-50 ${colors[color]}`}>
      <div className="font-medium">{title}</div>
      <div className="text-xs text-slate-400 mt-1">{desc}</div>
    </button>
  );
}

function Info({ label, value }: { label: string; value: string }) {
  return <div className="bg-slate-900 border border-slate-800 rounded p-2"><div className="text-xs text-slate-500">{label}</div><div className="text-sm text-slate-200">{value}</div></div>;
}

function InfoCard({ label, value }: { label: string; value: string }) {
  return <div className="bg-slate-950 rounded p-3 border border-slate-800"><div className="text-xs text-slate-400">{label}</div><div className="text-2xl font-bold">{value}</div></div>;
}
