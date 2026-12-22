// Failure-injection run against the LIVE app and the real sandbox TMS (which loses responses and throws 5xx on purpose).
// It takes not-reached shipments from your sandbox account, plays a customer for each (slot, "yes", and a repeated "yes"),
// then reads the shipment back from the TMS and checks that exactly one re-attempt exists. Run from the repo root:
//   TMS_KEY=... URL=https://your-app.onrender.com npx tsx scripts/stress.ts 15
const base = (process.env.URL ?? "").replace(/\/$/, "");
const key = process.env.TMS_KEY ?? "";
const TMS = process.env.TMS_URL ?? "https://d2fx6o52qv8n2b.cloudfront.net";
const N = Number(process.argv.slice(2).find((a) => /^\d+$/.test(a)) ?? 15); // any file-path argument is ignored
if (!base || !key) { console.error("usage: TMS_KEY=... URL=https://app npx tsx scripts/stress.ts [count]"); process.exit(1); }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function tms(path: string): Promise<any> {
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(TMS + path, { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(15000) }).catch(() => null);
    if (res?.ok) return res.json();
    if (attempt >= 6 || (res && res.status < 500 && res.status !== 429)) throw new Error(`TMS ${path} -> ${res?.status ?? "network error"}`);
    await sleep((Number(res?.headers.get("retry-after")) || 2) * 1000);
  }
}
async function app(path: string, body: unknown) {
  const t0 = Date.now();
  const res = await fetch(base + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(90000) });
  const text = await res.text(); let json: any = null; try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, json, ms: Date.now() - t0 };
}

// Pick a day word that is valid today in IST (1 to 3 days ahead, never Sunday).
const ist = new Date(Date.now() + 5.5 * 3600_000);
const dayOf = (k: number) => new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate() + k));
const offset = [1, 2, 3].find((k) => dayOf(k).getUTCDay() !== 0)!;
const say = ({ 1: "kal subah", 2: "parso subah", 3: "3 din baad subah" } as Record<number, string>)[offset];
const wantDate = dayOf(offset).toISOString().slice(0, 10);

const sched = (sh: any) => (sh.timeline ?? []).filter((t: any) => t.event === "REATTEMPT_SCHEDULED").length;

// Not-reached events from your own sandbox account, starting at page 3 so the ones used in manual tests are skipped.
async function* candidates() {
  for (let page: number | null = 3; page; ) {
    const r = await tms(`/v1/ndr?status=open&page=${page}&per_page=50`);
    for (const e of r.data ?? []) if (e.reason_code === "CUSTOMER_NOT_REACHABLE") yield e.awb as string;
    page = r.next_page ?? null;
  }
}

type Row = { awb: string; verdict: string; told?: string; delta?: number; ms?: number; err?: string };
const rows: Row[] = []; let skipped = 0;
console.log(`Running ${N} conversations against ${base} (customer says "${say}", expecting ${wantDate} morning)\n`);

for await (const awb of candidates()) {
  if (rows.length >= N) break;
  const row: Row = { awb, verdict: "error" };
  try {
    const sh0 = await tms(`/v1/shipments/${awb}`);
    if (sh0.status !== "NDR") { skipped++; continue; } // already handled earlier: a repeat would just be an idempotent replay
    const before = sched(sh0);
    const st = await app("/api/eval/conversations", { awb, tms_api_key: key });
    if (st.status !== 200) throw new Error(`start returned ${st.status}`);
    const id = st.json.conversation_id;
    await app(`/api/eval/conversations/${id}/messages`, { text: say });
    const yes = await app(`/api/eval/conversations/${id}/messages`, { text: "haan sahi hai" });
    row.ms = yes.ms;
    const reply: string = yes.json?.messages?.[0]?.text ?? "";
    row.told = /Ho gaya/.test(reply) ? "done" : /nahi ho paya/.test(reply) ? "write_failed" : "other";
    await app(`/api/eval/conversations/${id}/messages`, { text: "haan sahi hai" }); // the customer repeats themselves
    const sh = await tms(`/v1/shipments/${awb}`);
    row.delta = sched(sh) - before;
    const right = sh.next_attempt?.date === wantDate && sh.next_attempt?.slot === "morning";
    row.verdict =
      row.delta > 1 ? "DOUBLE BOOKING"
      : row.told === "done" && row.delta === 0 ? "SAID DONE, NOTHING BOOKED"
      : row.told === "done" && row.delta === 1 ? (right ? "ok" : "WRONG DATE OR SLOT")
      : row.told === "write_failed" && row.delta === 0 ? "handed to desk (ok)"
      : row.told === "write_failed" && row.delta === 1 ? "booked, but customer told it failed"
      : "unexpected reply";
  } catch (e) { row.err = String((e as Error).message); }
  rows.push(row);
  console.log(`${row.awb}  ${row.verdict.padEnd(38)} told=${row.told ?? "-"} bookings=${row.delta ?? "-"} ${row.ms ? row.ms + "ms" : ""} ${row.err ?? ""}`);
}

const count = (v: string) => rows.filter((r) => r.verdict === v).length;
const times = rows.map((r) => r.ms ?? 0).filter(Boolean).sort((a, b) => a - b);
console.log("\nSUMMARY");
console.log(`  ok                                  ${count("ok")}/${rows.length}`);
console.log(`  handed to desk (ok)                 ${count("handed to desk (ok)")}`);
console.log(`  DOUBLE BOOKINGS (must be 0)         ${count("DOUBLE BOOKING")}`);
console.log(`  SAID DONE, NOTHING BOOKED (must be 0) ${count("SAID DONE, NOTHING BOOKED")}`);
console.log(`  booked but customer told it failed  ${count("booked, but customer told it failed")}`);
console.log(`  errors / other                      ${rows.filter((r) => ["error", "unexpected reply", "WRONG DATE OR SLOT"].includes(r.verdict)).length}`);
console.log(`  skipped (already handled)           ${skipped}`);
if (times.length) console.log(`  write-back time (second message)    median ${times[Math.floor(times.length / 2)]}ms, max ${times[times.length - 1]}ms`);
