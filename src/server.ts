import express from "express";
import { Orchestrator } from "./orchestrator.js";
import { TmsClient } from "./tmsClient.js";
import { RateLimiter } from "./rateLimiter.js";

export function buildApp(orch = new Orchestrator(), makeTms = (key: string) => limiterFor(key)) {
  const app = express();
  app.use(express.json());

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

  // Ops console API.
  app.get("/api/conversations", (_q, res) => res.json([...orch.convs.values()].map((c) => ({ id: c.id, awb: c.awb, brand: c.brand, stage: c.state.stage, reason: c.state.reason, outcome: c.outcome ?? null, takenOver: c.takenOver, startedAt: c.startedAt, resolvedAt: c.resolvedAt ?? null }))));
  app.get("/api/conversations/:id", (q, res) => { const c = orch.convs.get(q.params.id); c ? res.json({ id: c.id, awb: c.awb, messages: c.messages, timeline: c.timeline, takenOver: c.takenOver, outcome: c.outcome ?? null }) : res.sendStatus(404); });
  app.post("/api/conversations/:id/takeover", (q, res) => { orch.takeover(q.params.id); res.json({ ok: true }); });
  app.post("/api/conversations/:id/ops-message", (q, res) => { orch.opsMessage(q.params.id, String(q.body?.text ?? "")); res.json({ ok: true }); });
  app.get("/api/metrics", (_q, res) => res.json(orch.metrics()));
  return app;
}

const limiters = new Map<string, RateLimiter>(); // one 30/min budget per TMS key
function limiterFor(key: string) {
  if (!limiters.has(key)) limiters.set(key, new RateLimiter());
  return new TmsClient({ baseUrl: process.env.TMS_URL ?? "https://d2fx6o52qv8n2b.cloudfront.net", apiKey: key, limiter: limiters.get(key)! });
}

if (process.argv[1]?.endsWith("server.ts") || process.argv[1]?.endsWith("server.js")) {
  buildApp().listen(Number(process.env.PORT ?? 3000), () => console.log("listening"));
}
