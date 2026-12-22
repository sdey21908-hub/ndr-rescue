// One-off check that your Gemini key and model name work. Sends only invented sample sentences (no customer data).
// Run from the repo root:  set -a; source .env; set +a; npx tsx scripts/gemini-check.ts
import { makeGeminiLlm } from "../src/gemini.ts";

const key = process.env.GEMINI_API_KEY;
if (!key || key.includes("paste_your_key")) { console.error("GEMINI_API_KEY is not set in .env"); process.exit(1); }
const g = makeGeminiLlm({ apiKey: key, model: process.env.GEMINI_MODEL });
console.log("model:", g.model);

const samples = [
  "kabhi bhi aa jao bas phone mat uthana",
  "this Saturday afternoon works for me",
  "ஞாயிற்றுக்கிழமை வேண்டாம், திங்கள் காலை வாங்க",
  "can I pay with google pay instead",
  "kya aap mujhe kuch paise wapas denge",
  "aap log bahut ghatiya service dete ho",
  "ji bilkul, bhej dijiye",
];
for (const t of samples) console.log(JSON.stringify(t), "->", JSON.stringify(await g.llm(t, "CUSTOMER_NOT_REACHABLE")));
console.log("stats:", g.stats);
if (g.stats.errors) console.log("\nLAST ERROR:", g.stats.lastError, "\nIf this says 404, the model name is wrong: set GEMINI_MODEL in .env to a model listed in Google AI Studio.");
