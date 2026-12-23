import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Orchestrator } from "./orchestrator.js";
import { Poller } from "./poller.js";
import { makeGeminiLlm } from "./gemini.js";
import { TmsClient } from "./tmsClient.js";
import { RateLimiter } from "./rateLimiter.js";

export function buildApp(orch = new Orchestrator(), makeTms = (key: string) => limiterFor(key), poller?: Poller, llmStats?: unknown) {
  const app = express();
  app.use(express.json());

  app.get("/healthz", (_q, res) => res.json({ ok: true, conversations: orch.convs.size, eval_hooks: process.env.EVAL_HOOKS === "1" }));

  // Test hooks used by the organisers' automated tests (enabled with EVAL_HOOKS=1).
  if (process.env.EVAL_HOOKS === "1") {
    app.post("/api/eval/conversations", async (req, res) => {
      try {
        const { awb, tms_api_key } = req.body ?? {};
        if (!awb || !tms_api_key) return res.status(400).json({ error: "awb and tms_api_key required" });
        const { conv, replies } = await orch.start(awb, makeTms(tms_api_key));
        res.json({ conversation_id: conv.id, messages: replies.map((text) => ({ text })) });
      } catch (e) { res.status(502).json({ error: String((e as Error).message) }); }
    });
    app.post("/api/eval/conversations/:id/messages", async (req, res) => {
      try { const replies = await orch.message(req.params.id, String(req.body?.text ?? "")); res.json({ messages: replies.map((text) => ({ text })) }); }
      catch (e) { res.status(404).json({ error: String((e as Error).message) }); }
    });
  }

  // Customer chat screen. Uses the server's own TMS key (TMS_KEY) unless one is passed.
  app.post("/api/chat/start", async (req, res) => {
    try {
      const awb = String(req.body?.awb ?? "").trim();
      const key = String(req.body?.tms_api_key || process.env.TMS_KEY || "");
      if (!awb) return res.status(400).json({ error: "awb required" });
      if (!key) return res.status(500).json({ error: "TMS_KEY is not set on the server" });
      const last = orch.group(awb).at(-1);
      if (last && ((last.takenOver && !last.deskResolved) || last.confirmation === "pending" || last.confirmation === "no" || (!["done", "closed", "opted_out"].includes(last.state.stage) && !last.deskResolved))) return res.json({ conversation_id: last.id });
      const { conv } = await orch.start(awb, makeTms(key), { languageMenu: true });
      res.json({ conversation_id: conv.id });
    } catch (e) { res.status(502).json({ error: String((e as Error).message) }); }
  });
  app.post("/api/chat/:id/message", async (req, res) => {
    try { await orch.message(req.params.id, String(req.body?.text ?? "")); res.json({ ok: true }); }
    catch (e) { res.status(404).json({ error: String((e as Error).message) }); }
  });

  // Ops console API.
  app.get("/api/conversations", (_q, res) => res.json(orch.shipments().map((c) => ({
    id: c.id, awb: c.awb, brand: c.brand, city: c.city, lang: c.state.lang, stage: c.state.stage, reason: c.state.reason,
    outcome: c.outcome ?? null, confirmation: c.confirmation ?? null, desk: c.desk ?? null, takenOver: c.takenOver, startedAt: c.startedAt, resolvedAt: c.resolvedAt ?? null, messageCount: orch.group(c.awb).reduce((n, x) => n + x.messages.length, 0), ids: orch.group(c.awb).map((x) => x.id),
  })).sort((a, b) => b.startedAt.localeCompare(a.startedAt))));
  app.get("/api/conversations/:id", (q, res) => {
    const c = orch.convs.get(q.params.id);
    if (!c) return res.sendStatus(404);
    const g = orch.group(c.awb), lead = orch.lead(c.awb);
    const byTime = <T extends { at: string }>(a: T[]) => a.sort((x, y) => x.at.localeCompare(y.at));
    res.json({ id: c.id, awb: c.awb, brand: c.brand, reason: c.state.reason, lang: c.state.lang, languages: c.state.choices ?? [], messages: byTime(g.flatMap((x) => x.messages)), timeline: byTime(g.flatMap((x) => x.timeline)), takenOver: lead.takenOver, outcome: lead.outcome ?? null, confirmation: lead.confirmation ?? null, desk: lead.desk ?? null });
  });
  app.post("/api/conversations/:id/takeover", (q, res) => { try { orch.takeover(q.params.id); res.json({ ok: true }); } catch { res.sendStatus(404); } });
  app.post("/api/conversations/:id/ask-resolved", (q, res) => { try { orch.askResolved(q.params.id); res.json({ ok: true }); } catch (e) { res.status(400).json({ error: String((e as Error).message) }); } });
  app.post("/api/conversations/:id/desk-decision", (q, res) => { try { orch.deskDecide(q.params.id, q.body?.resolved === true); res.json({ ok: true }); } catch (e) { res.status(400).json({ error: String((e as Error).message) }); } });
  app.post("/api/conversations/:id/ops-message", (q, res) => { try { orch.opsMessage(q.params.id, String(q.body?.text ?? "")); res.json({ ok: true }); } catch { res.sendStatus(404); } });
  app.get("/api/metrics", (_q, res) => res.json({ ...orch.metrics(), llm: llmStats ?? null }));

  // NDR feed poller (enabled with POLL=1): status, and a manual "poll now" for demos.
  app.get("/api/poller", (_q, res) => res.json(poller ? { enabled: true, ...poller.stats } : { enabled: false }));
  app.post("/api/poller/run", async (_q, res) => {
    if (!poller) return res.status(400).json({ error: "poller is not enabled (start the server with POLL=1)" });
    await poller.cycle(); res.json({ enabled: true, ...poller.stats });
  });

  // Static UI: ops console + customer chat (public/index.html).
  app.use(express.static(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "public")));
  return app;
}

const limiters = new Map<string, RateLimiter>(); // one 30/min budget per TMS key
function limiterFor(key: string) {
  if (!limiters.has(key)) limiters.set(key, new RateLimiter());
  return new TmsClient({ baseUrl: process.env.TMS_URL ?? "https://d2fx6o52qv8n2b.cloudfront.net", apiKey: key, limiter: limiters.get(key)! });
}

if (process.argv[1]?.endsWith("server.ts") || process.argv[1]?.endsWith("server.js")) {
  // Optional model fallback: switched on only when GEMINI_API_KEY is set.
  const gemini = process.env.GEMINI_API_KEY ? makeGeminiLlm({ apiKey: process.env.GEMINI_API_KEY, model: process.env.GEMINI_MODEL }) : undefined;
  if (gemini) console.log(`model fallback on (${gemini.model})`);
  const orch = new Orchestrator(undefined, gemini?.llm);
  let poller: Poller | undefined;
  if (process.env.POLL === "1") {
    if (!process.env.TMS_KEY) console.error("POLL=1 needs TMS_KEY; poller not started");
    else {
      const min = (name: string, dflt: number) => Number(process.env[name] ?? dflt) * 60_000;
      poller = new Poller(orch, limiterFor(process.env.TMS_KEY), {
        intervalMs: Number(process.env.POLL_INTERVAL_S ?? 60) * 1000,
        maxNewPerPoll: Number(process.env.POLL_MAX ?? 20),
        remindAfterMs: min("REMIND_AFTER_MIN", 30), handoverAfterMs: min("HANDOVER_AFTER_MIN", 60),
      });
      poller.start();
      console.log("poller started");
    }
  }
  buildApp(orch, undefined, poller, gemini?.stats).listen(Number(process.env.PORT ?? 3000), () => console.log("listening"));
}
