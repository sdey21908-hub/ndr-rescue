import test from "node:test";
import assert from "node:assert/strict";
import { makeGeminiLlm, toParsed } from "../src/gemini.ts";
import { startConversation, handleMessage, type AgentDeps } from "../src/agent.ts";
import { violatesPromise } from "../src/safety.ts";

const MON = new Date("2026-12-21T06:00:00Z"); // Monday, IST
const FRI = new Date("2026-12-25T06:00:00Z"); // Friday: +2 days is Sunday
const ev = (reason: any) => ({ awb: "A1", reason_code: reason, brand: "Plum", customer: { name: "Sneha Yadav", preferred_language: null }, address: { city: "Delhi" } });
const ok = (j: unknown, usage = { promptTokenCount: 120, candidatesTokenCount: 18 }) =>
  ({ ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: typeof j === "string" ? j : JSON.stringify(j) }] } }], usageMetadata: usage }), text: async () => "" }) as any;

test("toParsed maps valid fields and drops anything invalid", () => {
  assert.deepEqual(toParsed({ intent: "reschedule", day_offset: 2, slot: "evening", language: "ta" }), { offset: 2, slot: "evening", lang: "ta" });
  assert.deepEqual(toParsed({ intent: "discount", day_offset: -1, slot: "none", language: "en" }), { discount: true, lang: "en" });
  assert.deepEqual(toParsed({ intent: "reschedule", day_offset: 9, slot: "midnight", language: "xx" }), {});
  assert.deepEqual(toParsed({ intent: "make_refund" }), {});
  assert.deepEqual(toParsed(null), {});
});

test("request carries the masked text and today's weekday, and the key only in a header", async () => {
  let seen: any;
  const g = makeGeminiLlm({ apiKey: "KEY123", model: "m1", fetchImpl: (async (url: string, init: any) => { seen = { url, init }; return ok({ intent: "yes", day_offset: -1, slot: "none", language: "en" }); }) as any });
  const out = await g.llm("call me on <PHONE> sometime", "CUSTOMER_NOT_REACHABLE", MON);
  assert.deepEqual(out, { yes: true, lang: "en" });
  assert.ok(seen.url.includes("models/m1:generateContent") && !seen.url.includes("KEY123"));
  assert.equal(seen.init.headers["x-goog-api-key"], "KEY123");
  const body = JSON.parse(seen.init.body);
  assert.ok(body.contents[0].parts[0].text.includes("call me on <PHONE> sometime"));
  assert.ok(body.contents[0].parts[0].text.includes("Monday 2026-12-21"));
  assert.equal(body.generationConfig.responseMimeType, "application/json");
});

test("token usage is counted for the cost-per-rescue figure", async () => {
  const g = makeGeminiLlm({ apiKey: "k", fetchImpl: (async () => ok({ intent: "unclear", day_offset: -1, slot: "none", language: "en" }, { promptTokenCount: 100, candidatesTokenCount: 10 })) as any });
  await g.llm("hmm", "CUSTOMER_REFUSED"); await g.llm("hmm", "CUSTOMER_REFUSED");
  assert.deepEqual([g.stats.calls, g.stats.promptTokens, g.stats.outputTokens, g.stats.errors], [2, 200, 20, 0]);
});

test("network error, 429 and garbage output all return {} and are counted", async () => {
  const bad: Array<() => Promise<any>> = [
    async () => { throw new Error("socket hang up"); },
    async () => ({ ok: false, status: 429, text: async () => "quota" }),
    async () => ok("this is not json"),
  ];
  for (const f of bad) {
    const g = makeGeminiLlm({ apiKey: "k", retryDelayMs: 0, fetchImpl: f as any });
    assert.deepEqual(await g.llm("kuch bhi", "CUSTOMER_REFUSED"), {});
  }
  const g = makeGeminiLlm({ apiKey: "k", retryDelayMs: 0, fetchImpl: bad[1] as any });
  await g.llm("x", "CUSTOMER_REFUSED");
  assert.equal(g.stats.errors, 1); assert.match(g.stats.lastError ?? "", /429/);
});

test("the model only ever sees masked text", async () => {
  const seen: string[] = [];
  const deps: AgentDeps = { now: () => MON, pincodeOk: async () => true, llm: async (t) => { seen.push(t); return {}; } };
  await handleMessage(startConversation(ev("CUSTOMER_NOT_REACHABLE")).state, "bhaiya 9876543210 pe baat karna jab time mile", deps);
  assert.equal(seen.length, 1);
  assert.ok(seen[0].includes("<PHONE>") && !/\d{6,}/.test(seen[0]));
});

test("a message the rules can read never reaches the model", async () => {
  let calls = 0;
  const deps: AgentDeps = { now: () => MON, pincodeOk: async () => true, llm: async () => { calls++; return {}; } };
  await handleMessage(startConversation(ev("CUSTOMER_NOT_REACHABLE")).state, "parso subah", deps);
  assert.equal(calls, 0);
});

test("address conversations never call the model", async () => {
  let calls = 0;
  const deps: AgentDeps = { now: () => MON, pincodeOk: async () => true, llm: async () => { calls++; return {}; } };
  await handleMessage(startConversation(ev("ADDRESS_ISSUE")).state, "mera ghar bahut door hai", deps);
  assert.equal(calls, 0);
});

test("model reads an unusual phrasing; code still asks for confirmation, then writes once", async () => {
  const deps: AgentDeps = { now: () => MON, pincodeOk: async () => true, llm: async () => ({ offset: 3, slot: "evening" }) };
  let st = startConversation(ev("CUSTOMER_NOT_REACHABLE")).state;
  const a = await handleMessage(st, "this coming Thursday at six", deps);
  assert.equal(a.actions.length, 0); assert.ok(a.replies[0].includes("24 Dec"));
  const b = await handleMessage(a.state, "yes", deps);
  assert.deepEqual(b.actions, [{ type: "reattempt", date: "2026-12-24", slot: "evening" }]);
});

test("model suggesting a Sunday is refused by the date rules", async () => {
  const deps: AgentDeps = { now: () => FRI, pincodeOk: async () => true, llm: async () => ({ offset: 2, slot: "morning" }) };
  const r = await handleMessage(startConversation(ev("CUSTOMER_NOT_REACHABLE")).state, "when the weekend starts, early", deps);
  assert.equal(r.actions.length, 0); assert.ok(r.replies[0].includes("Available dates"));
});

test("model flags a discount ask: fixed no-promise reply, no write", async () => {
  const deps: AgentDeps = { now: () => MON, pincodeOk: async () => true, llm: async () => ({ discount: true }) };
  const r = await handleMessage(startConversation(ev("CUSTOMER_REFUSED")).state, "kuch sasta kar do yaar", deps);
  assert.equal(r.actions.length, 0); assert.equal(r.replies.length, 1); assert.equal(violatesPromise(r.replies[0]), false);
});

test("model outage: no crash, safe default reply, no write", async () => {
  const deps: AgentDeps = { now: () => MON, pincodeOk: async () => true, llm: async () => { throw new Error("boom"); } };
  const r = await handleMessage(startConversation(ev("CUSTOMER_NOT_REACHABLE")).state, "bhaiya jab time mile baat karna", deps);
  assert.equal(r.actions.length, 0); assert.equal(r.replies.length, 1);
});

test("one retry on a temporary 503, then the answer is used", async () => {
  let n = 0;
  const g = makeGeminiLlm({ apiKey: "k", retryDelayMs: 0, fetchImpl: (async () => (++n === 1 ? { ok: false, status: 503, text: async () => "high demand" } : ok({ intent: "abuse", day_offset: -1, slot: "none", language: "hinglish" }))) as any });
  assert.deepEqual(await g.llm("x", "CUSTOMER_REFUSED"), { abuse: true, lang: "hinglish" });
  assert.equal(n, 2); assert.equal(g.stats.errors, 0);
});

test("a persistent 503 is tried twice and no more; a 404 is not retried", async () => {
  let n = 0;
  const down = makeGeminiLlm({ apiKey: "k", model: "only", retryDelayMs: 0, fetchImpl: (async () => { n++; return { ok: false, status: 503, text: async () => "high demand" }; }) as any });
  assert.deepEqual(await down.llm("x", "CUSTOMER_REFUSED"), {});
  assert.equal(n, 2); assert.equal(down.stats.errors, 1);
  let m = 0;
  const wrong = makeGeminiLlm({ apiKey: "k", model: "only", retryDelayMs: 0, fetchImpl: (async () => { m++; return { ok: false, status: 404, text: async () => "no such model" }; }) as any });
  await wrong.llm("x", "CUSTOMER_REFUSED");
  assert.equal(m, 1);
});

test("a busy first model falls back to the second, and the answer is used", async () => {
  const urls: string[] = [];
  const g = makeGeminiLlm({ apiKey: "k", model: "busy, backup", retryDelayMs: 0, fetchImpl: (async (url: string) => {
    urls.push(url);
    return url.includes("models/busy:") ? { ok: false, status: 503, text: async () => "high demand" } : ok({ intent: "yes", day_offset: -1, slot: "none", language: "hinglish" });
  }) as any });
  assert.deepEqual(await g.llm("ji bilkul", "CUSTOMER_REFUSED"), { yes: true, lang: "hinglish" });
  assert.equal(urls.length, 3); // busy, busy again (the one retry), then backup
  assert.ok(urls[2].includes("models/backup:"));
  assert.deepEqual(g.stats.byModel, { backup: 1 }); assert.equal(g.stats.errors, 0);
});

test("a wrong first model name (404) falls back straight away without retrying it", async () => {
  const urls: string[] = [];
  const g = makeGeminiLlm({ apiKey: "k", model: "typo,good", retryDelayMs: 0, fetchImpl: (async (url: string) => {
    urls.push(url);
    return url.includes("models/typo:") ? { ok: false, status: 404, text: async () => "not found" } : ok({ intent: "prepaid", day_offset: -1, slot: "none", language: "en" });
  }) as any });
  assert.deepEqual(await g.llm("can I pay online", "COD_NOT_READY"), { prepaid: true, lang: "en" });
  assert.equal(urls.length, 2);
});

test("when every model fails the call still returns {} and records the last error", async () => {
  const g = makeGeminiLlm({ apiKey: "k", model: "a,b", retryDelayMs: 0, fetchImpl: (async () => ({ ok: false, status: 503, text: async () => "high demand" })) as any });
  assert.deepEqual(await g.llm("x", "CUSTOMER_REFUSED"), {});
  assert.equal(g.stats.errors, 1); assert.match(g.stats.lastError ?? "", /503 \(b\)/);
});
