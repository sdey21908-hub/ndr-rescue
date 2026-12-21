import test from "node:test";
import assert from "node:assert/strict";
import { Orchestrator } from "../src/orchestrator.ts";
import type { Tms } from "../src/executor.ts";

const MON = () => new Date("2026-12-21T06:00:00Z");

// In-memory TMS that dedupes on Idempotency-Key, and can lose the response of a write that succeeded.
class FakeTms implements Tms {
  sh: any = { awb: "A1", status: "NDR", payment_mode: "COD", address: { line1: "108, Civil Lines", city: "Mumbai", pincode: "400013" }, next_attempt: null, opted_out: false };
  applied = 0; loseNext = 0; down = false; seen = new Set<string>();
  async getNdr() { return { data: [{ awb: "A1", brand: "Plum", reason_code: "CUSTOMER_NOT_REACHABLE", customer: { name: "Sneha Yadav", preferred_language: null }, address: { city: "Mumbai" } }] }; }
  async getShipment() { return structuredClone(this.sh); }
  async pincode() { return { serviceable: true }; }
  private async write(key: string, fn: () => void) {
    if (this.down) throw new Error("500");
    if (!this.seen.has(key)) { this.seen.add(key); fn(); this.applied++; }
    if (this.loseNext > 0) { this.loseNext--; throw new Error("500 response lost"); }
    return structuredClone(this.sh);
  }
  reattempt(_a: string, b: any, k: string) { return this.write(k, () => { this.sh.status = "REATTEMPT_SCHEDULED"; this.sh.next_attempt = { date: b.date, slot: b.slot }; }); }
  updateAddress(_a: string, b: any, k: string) { return this.write(k, () => { this.sh.address = { ...b }; }); }
  setPrepaid(_a: string, k: string) { return this.write(k, () => { this.sh.payment_mode = "prepaid"; }); }
  confirmRto(_a: string, _r: string, k: string) { return this.write(k, () => { this.sh.status = "RTO_CONFIRMED"; }); }
  optOut(_a: string, k: string) { return this.write(k, () => { this.sh.opted_out = true; }); }
}

test("lost write response: exactly one reschedule, customer still told it's done", async () => {
  const tms = new FakeTms(); tms.loseNext = 1;
  const o = new Orchestrator(MON); const { conv } = await o.start("A1", tms);
  await o.message(conv.id, "parso subah");
  const r = await o.message(conv.id, "haan sahi hai");
  assert.equal(tms.applied, 1);
  assert.equal(tms.sh.next_attempt.date, "2026-12-23");
  assert.ok(r[0].includes("Ho gaya"));
});
test("customer repeating 'yes' does not book twice", async () => {
  const tms = new FakeTms(); const o = new Orchestrator(MON); const { conv } = await o.start("A1", tms);
  await o.message(conv.id, "tomorrow morning"); await o.message(conv.id, "yes"); await o.message(conv.id, "yes");
  assert.equal(tms.applied, 1);
});
test("TMS down: no false 'done', conversation handed over", async () => {
  const tms = new FakeTms(); const o = new Orchestrator(MON); const { conv } = await o.start("A1", tms);
  await o.message(conv.id, "tomorrow morning"); tms.down = true;
  const r = await o.message(conv.id, "yes");
  assert.ok(r[0].includes("couldn't update"));
  assert.equal(conv.outcome, "handover");
});
test("STOP calls opt-out once and silences the bot; human takeover silences it too", async () => {
  const tms = new FakeTms(); const o = new Orchestrator(MON); const { conv } = await o.start("A1", tms);
  await o.message(conv.id, "STOP"); assert.equal(tms.sh.opted_out, true);
  assert.deepEqual(await o.message(conv.id, "tomorrow morning"), []);
  const b = await o.start("A1", new FakeTms()); o.takeover(b.conv.id);
  assert.deepEqual(await o.message(b.conv.id, "tomorrow morning"), []);
});
test("metrics and timeline are filled", async () => {
  const tms = new FakeTms(); const o = new Orchestrator(MON); const { conv } = await o.start("A1", tms);
  await o.message(conv.id, "tomorrow morning"); await o.message(conv.id, "yes");
  assert.equal(o.metrics().rescued_pct, 100);
  assert.ok(conv.timeline.some((t) => t.event === "tms_write_ok"));
});
