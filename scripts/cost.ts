// Prints the ₹ model cost per rescued shipment from a running app's counters.
// Usage: USD_PER_M_IN=1 USD_PER_M_OUT=5 [INR_PER_USD=90] npx tsx scripts/cost.ts https://your-app
const base = (process.argv[2] ?? "http://localhost:3000").replace(/\/$/, "");
const inUsd = Number(process.env.USD_PER_M_IN), outUsd = Number(process.env.USD_PER_M_OUT), fx = Number(process.env.INR_PER_USD ?? 90);
if (!Number.isFinite(inUsd) || !Number.isFinite(outUsd)) { console.error("Set USD_PER_M_IN and USD_PER_M_OUT (price per million tokens)."); process.exit(1); }
const m: any = await (await fetch(`${base}/api/metrics`)).json();
const llm = m.llm ?? { calls: 0, promptTokens: 0, outputTokens: 0 };
const usd = (llm.promptTokens / 1e6) * inUsd + (llm.outputTokens / 1e6) * outUsd;
const rescued = m.rescued ?? Math.round(((m.rescued_pct ?? 0) / 100) * (m.contacted ?? 0));
console.log(`model calls ${llm.calls}, tokens in ${llm.promptTokens} out ${llm.outputTokens}`);
console.log(`model cost ₹${(usd * fx).toFixed(4)} in total, rescued shipments ${rescued}`);
console.log(rescued ? `₹ per rescued shipment: ${((usd * fx) / rescued).toFixed(4)}` : "No rescued shipments yet.");
