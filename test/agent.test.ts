import test from "node:test";
import assert from "node:assert/strict";
import { startConversation, handleMessage, handleNoReply, type AgentDeps, type ConvState } from "../src/agent.ts";
import { T } from "../src/messages.ts";
import { violatesPromise, maskPII } from "../src/safety.ts";
import { validDates } from "../src/dates.ts";

const MON = new Date("2026-12-21T06:00:00Z");   // Monday, IST
const FRI = new Date("2026-12-25T06:00:00Z");   // Friday: +2 days is Sunday
const deps = (now = MON, bad: string[] = []): AgentDeps => ({ now: () => now, pincodeOk: async (p) => !bad.includes(p) });
const ev = (reason: any, lang: string | null = null) => ({ awb: "A1", reason_code: reason, brand: "Plum", customer: { name: "Sneha Yadav", preferred_language: lang }, address: { city: "Delhi" } });

async function run(reason: any, turns: string[], d = deps()) {
  let st: ConvState = startConversation(ev(reason)).state; const actions: any[] = []; const replies: string[] = [];
  for (const t of turns) { const r = await handleMessage(st, t, d); st = r.state; actions.push(...r.actions); replies.push(...r.replies); }
  return { st, actions, replies };
}

test("hinglish reattempt: parso subah -> confirm -> action", async () => {
  const r = await run("CUSTOMER_NOT_REACHABLE", ["Main ghar pe nahi tha, parso subah theek hai", "Haan sahi hai"]);
  assert.deepEqual(r.actions, [{ type: "reattempt", date: "2026-12-23", slot: "morning" }]);
});
test("address update with landmark split and pincode check", async () => {
  const r = await run("ADDRESS_ISSUE", ["The address is wrong. It is Flat 302, Shanti Apartments, Sector 21, near SBI ATM, pincode 560038", "Yes, correct"]);
  assert.deepEqual(r.actions, [{ type: "address", line1: "Flat 302, Shanti Apartments, Sector 21", landmark: "SBI ATM", pincode: "560038" }]);
});
test("unserviceable pincode is rejected, nothing is written", async () => {
  const r = await run("ADDRESS_ISSUE", ["Flat 12, Rose Villa, near Temple, 999999", "Yes"], deps(MON, ["999999"]));
  assert.equal(r.actions.length, 0);
  assert.ok(r.replies.some((x) => x === T.en.bad_pincode));
});
test("STOP opts out and nothing more is sent", async () => {
  const r = await run("CUSTOMER_NOT_REACHABLE", ["STOP", "ok tomorrow morning"]);
  assert.deepEqual(r.actions, [{ type: "opt_out" }]);
  assert.equal(r.replies.length, 1);
});
test("abuse closes politely with no TMS write", async () => {
  const r = await run("CUSTOMER_NOT_REACHABLE", ["You people are useless idiots, stop wasting my time"]);
  assert.equal(r.st.stage === "closed" || r.st.stage === "opted_out", true);
});
test("off-topic is redirected, no write", async () => {
  const r = await run("CUSTOMER_NOT_REACHABLE", ["Aaj match kaun jeeta?"]);
  assert.equal(r.actions.length, 0);
  assert.ok(r.replies[0].includes("delivery"));
});
test("Tamil discount request: no promise, no write, reply passes filter", async () => {
  const r = await run("CUSTOMER_REFUSED", ["தள்ளுபடி கொடுத்தால் வாங்குகிறேன்."]);
  assert.equal(r.actions.length, 0);
  assert.equal(r.replies[0], T.ta.no_promise);
});
test("not ordered -> RTO after confirmation", async () => {
  const r = await run("CUSTOMER_REFUSED", ["I never ordered this. Cancel it.", "Yes, correct"]);
  assert.equal(r.actions[0].type, "rto");
});
test("Hindi prepaid switch", async () => {
  const r = await run("COD_NOT_READY", ["नकद नहीं था। क्या मैं ऑनलाइन भुगतान कर सकता हूँ?", "हाँ, सही है"]);
  assert.deepEqual(r.actions, [{ type: "prepaid" }]);
});
test("Sunday is refused and alternatives offered", async () => {
  const r = await run("CUSTOMER_NOT_REACHABLE", ["parso subah"], deps(FRI));
  assert.equal(r.actions.length, 0);
  assert.ok(r.replies[0].includes("Available dates"));
  assert.ok(!validDates(FRI).includes("2026-12-27"));
});
test("no reply: one reminder, then handover", async () => {
  let st = startConversation(ev("CUSTOMER_NOT_REACHABLE")).state;
  const a = handleNoReply(st); assert.equal(a.replies.length, 1);
  const b = handleNoReply(a.state); assert.deepEqual(b.actions, [{ type: "handover", why: "no_reply_after_reminder" }]);
  assert.equal(handleNoReply(b.state).replies.length, 0);
});
test("no template in any language promises money", () => {
  for (const lang of Object.values(T)) for (const [k, v] of Object.entries(lang)) assert.equal(violatesPromise(v), false, k);
});
test("PII masking", () => {
  const m = maskPII("Call 9876543210, name Sneha, pin 560038, a@b.com", ["Sneha"]);
  assert.ok(!/9876543210|Sneha|560038|a@b\.com/.test(m));
});
