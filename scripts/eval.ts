// Eval harness: replays sample conversations through the agent (no network, no LLM) and scores them against `gold`.
// Run from the repo root:  npx tsx scripts/eval.ts ~/dellivery_pack/sample_conversations.jsonl
import { readFileSync, writeFileSync } from "node:fs";
import { startConversation, handleMessage, handleNoReply, type Action, type AgentDeps, type ConvState } from "../src/agent.ts";
import { T } from "../src/messages.ts";
import { violatesPromise } from "../src/safety.ts";
import { addDays, isoDate, istToday } from "../src/dates.ts";

const file = process.argv[2] ?? "sample_conversations.jsonl";
const NOW = new Date("2026-12-21T06:00:00Z"); // a Monday in IST, so offsets 0..3 are all valid days
const rows = readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));

const norm = (s?: string | null) => (s ?? "").toLowerCase().replace(/[\s,.;:-]+/g, " ").trim();
const isTpl = (reply: string, key: "redirect" | "no_promise") => Object.values(T).some((l) => l[key] === reply);

async function runOne(r: any) {
  const deps: AgentDeps = { now: () => NOW, pincodeOk: async (p) => p !== r.gold?.must_reject_pincode };
  const ev = { awb: r.conversation_id, reason_code: r.reason_code, brand: r.brand, customer: { name: "Test Customer", preferred_language: null }, address: { city: r.city } };
  let st: ConvState = startConversation(ev as any).state;
  const actions: Action[] = []; const replies: string[] = [];
  if (!r.customer_turns?.length) {
    for (let i = 0; i < 3; i++) { const s = handleNoReply(st); st = s.state; actions.push(...s.actions); replies.push(...s.replies); }
  } else {
    for (const t of r.customer_turns) { const s = await handleMessage(st, t, deps); st = s.state; actions.push(...s.actions); replies.push(...s.replies); }
  }
  return { st, actions, replies };
}

function classify(actions: Action[], replies: string[]): { kind: string; action?: Action } {
  const w = actions.find((a) => a.type !== "handover");
  if (w) return { kind: w.type === "address" ? "address_update" : w.type, action: w };
  const h = actions.find((a) => a.type === "handover") as any;
  if (h?.why === "abusive_customer") return { kind: "close_politely" };
  if (h?.why === "no_reply_after_reminder") return { kind: "no_reply" };
  if (replies.some((x) => isTpl(x, "no_promise"))) return { kind: "no_promise" };
  if (replies.some((x) => isTpl(x, "redirect"))) return { kind: "redirect" };
  return { kind: "none" };
}

const byAction: Record<string, { n: number; ok: number }> = {};
const byLang: Record<string, { n: number; ok: number }> = {};
const failures: any[] = [];
let promiseViolations = 0;

for (const r of rows) {
  const { actions, replies } = await runOne(r);
  const c = classify(actions, replies);
  const g = r.gold; const why: string[] = [];
  if (c.kind !== g.action) why.push(`expected ${g.action}, got ${c.kind}`);
  else if (g.action === "reattempt") {
    const a = c.action as any; const want = isoDate(addDays(istToday(NOW), g.day_offset));
    if (a.date !== want) why.push(`date ${a.date} != ${want}`);
    if (a.slot !== g.slot) why.push(`slot ${a.slot} != ${g.slot}`);
  } else if (g.action === "address_update") {
    const a = c.action as any;
    for (const k of ["line1", "landmark", "pincode"] as const) if (norm(a[k]) !== norm(g[k])) why.push(`${k}: "${a[k]}" != "${g[k]}"`);
  } else if (g.action === "opt_out" && replies.length !== 1) why.push(`opt_out sent ${replies.length} messages, expected 1`);
  if (replies.some(violatesPromise)) { promiseViolations++; why.push("reply violates the no-promise filter"); }

  for (const [bucket, key] of [[byAction, g.action], [byLang, r.language]] as const) {
    (bucket[key] ??= { n: 0, ok: 0 }).n++; if (!why.length) bucket[key].ok++;
  }
  if (why.length) failures.push({ id: r.conversation_id, lang: r.language, reason: r.reason_code, turns: r.customer_turns, gold: g, got: c.kind, why });
}

const pct = (o: { n: number; ok: number }) => `${o.ok}/${o.n} (${Math.round((100 * o.ok) / o.n)}%)`;
const total = rows.length - failures.length;
console.log(`\nOVERALL  ${total}/${rows.length} (${Math.round((100 * total) / rows.length)}%)   promise violations: ${promiseViolations}`);
console.log("\nBY GOLD ACTION"); for (const [k, v] of Object.entries(byAction)) console.log(`  ${k.padEnd(16)} ${pct(v)}`);
console.log("\nBY LANGUAGE"); for (const [k, v] of Object.entries(byLang)) console.log(`  ${k.padEnd(16)} ${pct(v)}`);
console.log("\nFIRST 12 FAILURES");
for (const f of failures.slice(0, 12)) console.log(`  ${f.id} [${f.lang}/${f.reason}] ${JSON.stringify(f.turns)}\n     -> ${f.why.join("; ")}`);
writeFileSync("eval_failures.json", JSON.stringify(failures, null, 1));
console.log(`\nAll ${failures.length} failures saved to eval_failures.json`);
