import test from "node:test";
import assert from "node:assert/strict";
import { startConversation, handleMessage, type AgentDeps, type ConvState } from "../src/agent.ts";
import { T } from "../src/messages.ts";

const MON = new Date("2026-12-21T06:00:00Z");
const deps: AgentDeps = { now: () => MON, pincodeOk: async () => true };
const ev = (brand: string, reason: any = "CUSTOMER_NOT_REACHABLE", lang: string | null = null) => ({ awb: "A1", reason_code: reason, brand, customer: { name: "Sneha Yadav", preferred_language: lang }, address: { city: "Delhi" } });
async function run(brand: string, turns: string[], reason: any = "CUSTOMER_NOT_REACHABLE", lang: string | null = null) {
  let st: ConvState = startConversation(ev(brand, reason, lang)).state; const actions: any[] = []; const replies: string[] = [];
  for (const t of turns) { const r = await handleMessage(st, t, deps); st = r.state; actions.push(...r.actions); replies.push(...r.replies); }
  return { st, actions, replies };
}
const withCfg = async (cfg: object, f: () => Promise<void>) => { process.env.BRAND_CONFIG = JSON.stringify(cfg); try { await f(); } finally { delete process.env.BRAND_CONFIG; } };

test("an unlisted brand gets everything allowed", async () => {
  const r = await run("Anything", ["I did not order this"]);
  assert.equal(r.st.stage, "awaiting_confirm");
});
test("a brand that disallows RTO sends the request to the desk, nothing is written", () => withCfg({ Plum: { allowedActions: ["reattempt", "address", "prepaid"] } }, async () => {
  const r = await run("Plum", ["I did not order this", "yes"]);
  assert.deepEqual(r.actions, [{ type: "handover", why: "action_not_allowed:rto" }]);
  assert.equal(r.replies[0], T.en.write_failed);
  assert.equal(r.st.stage, "handover");
}));
test("a brand that disallows prepaid does not offer the switch", () => withCfg({ Plum: { allowedActions: ["reattempt", "address", "rto"] } }, async () => {
  const r = await run("Plum", ["I will pay online instead"]);
  assert.equal(r.actions[0].why, "action_not_allowed:prepaid");
}));
test("a brand that allows re-attempts still books them", () => withCfg({ Plum: { allowedActions: ["reattempt"] } }, async () => {
  const r = await run("Plum", ["kal subah", "haan"]);
  assert.deepEqual(r.actions.map((a) => a.type), ["reattempt"]);
}));
test("a language outside the brand's list falls back to its first language", () => withCfg({ Plum: { languages: ["en", "hinglish"] } }, async () => {
  const r = await run("Plum", ["मुझे कल सुबह चाहिए"]);
  assert.ok(["en", "hinglish"].includes(r.st.lang));
}));
test("bad BRAND_CONFIG is ignored", async () => {
  process.env.BRAND_CONFIG = "{not json"; try { const r = await run("Plum", ["kal subah", "haan"]); assert.equal(r.actions.length, 1); } finally { delete process.env.BRAND_CONFIG; }
});
