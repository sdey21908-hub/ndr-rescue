# NDR Rescue

A conversational agent that rescues failed cash-on-delivery shipments for Dellivery. When the courier reports a failed delivery (an NDR), the agent messages the customer in their own language, fixes the problem (new slot, corrected address, prepaid switch, return), writes the result back to the TMS exactly once, and shows everything to the ops desk in a live console.

**Live demo:** https://ndr-rescue-pl8i.onrender.com (ops console on the first tab, a WhatsApp-style customer chat on the second)

## How it works

```
 TMS NDR feed ──poll──► Poller ──► Orchestrator ──► Agent (state machine)
 (open events)           │             │  ▲              │
                         │             │  └── replies ───┤  rules first, model only as a fallback
 Customer chat ──────────┼────────────►│                 ▼
 /api/eval/* hooks       │             │          Understand (code) ──► Gemini classifier (masked text only)
                         │             ▼
                         │         Executor ──► idempotent write: key + ledger + read-back ──► TMS
                         ▼             │
                    Ops console ◄──────┘  per-shipment timeline, takeover, metrics
```

- **Agent (`src/agent.ts`)** is a pure state machine with one flow per failure reason. It returns replies and actions and never calls the TMS itself.
- **Understanding (`src/understand.ts`)** reads each message with plain code: language, day, slot, yes/no, abuse, discount asks, and the address split. It is deterministic, free, and sends nothing anywhere.
- **Model fallback (`src/gemini.ts`)** only runs for messages the rules cannot read. It classifies into fixed fields (intent, day offset, slot, language). It never writes customer-facing text and never touches the TMS. Code validates everything it returns.
- **Executor (`src/executor.ts`)** performs each write against the TMS (see Idempotency below).
- **Poller (`src/poller.ts`)** polls the open NDR feed (the webhook drops events), starts one conversation per new event, sends one reminder after 30 minutes of silence and hands the case to the desk after 60 more.
- **Ops console (`public/index.html`)** has a live list with filters, the conversation, the shipment timeline, human takeover and metrics.

## Flows

| Reason code | What the agent does |
|---|---|
| Customer not reachable, future delivery requested | Asks for a day and slot, validates (today to 3 days ahead in IST, never Sunday), confirms back, books one re-attempt |
| Address issue | Collects house number, landmark and pincode, checks the pincode with the TMS, confirms back, updates the address |
| Customer refused | Offers a new slot or a return; if the customer says they never ordered it, confirms and marks RTO without arguing |
| COD not ready | Offers a switch to prepaid (the TMS sends the payment link) or a new slot |
| No reply | One reminder, then handover to the desk |

Also handled in every flow: STOP opts out and nothing more is sent, abuse closes politely with an ops contact and no write, off-topic messages are steered back to the delivery, and discount or refund asks get a fixed no-promise reply.

## Safety (enforced in code, not in a prompt)

- **No promises of money.** Every outgoing message passes a filter covering refunds, discounts, cashback and free delivery in English, Hinglish, Hindi and Tamil. A test checks every template in every language.
- **STOP** is checked before anything else, calls the opt-out endpoint once, and silences the bot.
- **PII masking.** Phone numbers, emails, pincodes, long numbers and the customer's name are masked before any model prompt and in the logs. A customer's address is parsed by code and is never sent to a model; address conversations never call the model at all.
- **The model cannot act.** It returns fixed enum fields. A Sunday or an out-of-range day it suggests is refused by the same date rules, and every outcome waits for the customer's confirmation before any write.
- **Failure is safe.** If the model or the TMS is down, the bot never claims success: it tells the customer the team will confirm and hands the case to the desk.

## Idempotency (the design that matters most)

The TMS can apply a write and lose the response. Every write therefore carries a deterministic `Idempotency-Key` (`awb:action:hash(params)`, no timestamps), is recorded in a local ledger, and after any timeout or 5xx the shipment is **read back before any retry**. If the desired state is already there, the write is marked done instead of being repeated. Tests simulate lost responses and a repeated "yes" and assert exactly one booking.

## Languages

Detected per message (English, Hinglish in Roman script, Hindi in Devanagari, Tamil), and the reply follows the customer's latest message. Opening messages use the stored preference, else Tamil for Tamil Nadu cities, else English.

## Evaluation

Run `npx tsx scripts/eval.ts` from the folder that holds `sample_conversations.jsonl`. It replays the 300 sample conversations in-process (no network, no model) and scores outcome, date and slot, address fields, opt-out behaviour and promise violations.

Result: **300/300, zero promise violations**. Caveat: the rules were tuned against these samples, so this overstates accuracy on unseen phrasings. That gap is what the model fallback and the confirm-before-write step are for.

## Cost per rescued shipment

Rules answer almost every message for free. The model is called only for a message the rules cannot read, and each call is small: about 295 input and 35 output tokens, measured live.

`USD_PER_M_IN=… USD_PER_M_OUT=… npx tsx scripts/cost.ts https://ndr-rescue-pl8i.onrender.com` reads the live token counters and rescued count from `/api/metrics` and prints the ₹ per rescued shipment. Prices are arguments, so the figure follows whatever Google charges that day.

Upper bound with deliberately high prices ($1 per million input tokens, $5 per million output tokens, ₹90 per $) and one model call per rescue: about ₹0.04. Even with ten calls per rescue it is under ₹0.5, against the brief's target of under ₹10. On the free tier the model cost today is ₹0. The real cost per rescue is then dominated by the WhatsApp message fees, which depend on the provider and are not part of this build.

## Bonus features, live

- **Pincode serviceability check.** In address conversations the pincode is checked against the TMS pincode API before anything is written. An unserviceable pincode is refused and the customer is asked for another one.
- **Replies in Hindi and Tamil script.** Hindi replies are in Devanagari and Tamil replies in Tamil script, following the customer's latest message.

## Per-brand configuration

`src/brands.ts` holds the policy for each brand: which outcomes the agent may write (`reattempt`, `address`, `prepaid`, `rto`) and which languages it may reply in. A brand that is not listed gets everything. An outcome a brand has not allowed is never written: the conversation goes to the desk with the reason `action_not_allowed:<type>`. A language outside the brand's list falls back to the brand's first one.

Brands can also be set without a code change, for example `BRAND_CONFIG='{"Bewakoof":{"allowedActions":["reattempt","address"]}}'`. Tone is not configurable: replies come from fixed, reviewed templates so that the no-promise filter can be tested on every one of them.

## Feature status

| Area | Status |
|---|---|
| TMS client: retries, backoff, rate limit, pagination, idempotent writes | Done, tested with lost responses |
| Conversation agent in English, Hinglish, Hindi, Tamil | Done, 300/300 on the samples |
| Re-attempt, address update (with pincode check), prepaid switch, RTO, opt-out | Done and written to the TMS |
| Correction after booking | Done, books a new re-attempt after confirmation |
| Reminder, then handover | Done |
| Ops console: list, filters, conversation view, takeover, metrics | Done |
| Per-shipment timeline | Done |
| Eval harness and cost per rescue | Done |
| Per-brand config (allowed actions, languages) | Done; tone is not configurable |
| Feed poller | Done, off by default on the live app (`POLL=1` turns it on) |
| Voice calls, real WhatsApp, console login, database persistence | Not built, see trade-offs |

## Test logins

There are none: the console and the chat have no login. The eval hooks need only a TMS sandbox key in the request body.

## AI usage log

- **Building:** I used Claude (Anthropic) as a coding and review assistant throughout: for the architecture, the code, the tests, the stress script and the documents. I ran every command, read the results and decided what to keep. Claude never had access to my keys; I put them in `.env` and in Render myself.
- **At runtime:** Gemini (`gemini-flash-lite-latest`, with `gemini-3.1-flash-lite` as fallback) is called only for a customer message the rules cannot read, in non-address conversations. It sees masked text only and returns enum fields. It never writes a reply and never calls the TMS.

## Run it

```bash
npm install
cp .env.example .env     # or create .env with the variables below
set -a; source .env; set +a
EVAL_HOOKS=1 npm start   # http://localhost:3000
npm test                 # 50 tests
```

| Variable | Purpose |
|---|---|
| `TMS_KEY`, `TMS_URL` | Sandbox API key and base URL (used by the chat screen and the poller) |
| `EVAL_HOOKS=1` | Enables the two `/api/eval/...` test hooks |
| `POLL=1`, `POLL_MAX`, `POLL_INTERVAL_S`, `REMIND_AFTER_MIN`, `HANDOVER_AFTER_MIN` | Turn on and tune the feed poller (off by default) |
| `GEMINI_API_KEY`, `GEMINI_MODEL` | Turn on the model fallback; `GEMINI_MODEL` may list several models separated by commas, tried in order |
| `PORT` | Defaults to 3000 |

## API

- `POST /api/eval/conversations` with `{awb, tms_api_key}` returns `{conversation_id, messages}`.
- `POST /api/eval/conversations/:id/messages` with `{text}` returns `{messages}` only after any write-back has finished.
- Ops: `GET /api/conversations`, `GET /api/conversations/:id`, `POST .../takeover`, `POST .../ops-message`, `GET /api/metrics`, `GET /api/poller`, `POST /api/poller/run`, `GET /healthz`.

## Trade-offs and known limits

- **State is in memory.** A restart loses conversations and the local ledger. Double-booking is still prevented by the TMS idempotency key and the read-back, but the console history is lost. Production would use Postgres.
- **The console has no login** (single tenant for the pilot) and should not be pointed at real customer data as it is.
- **WhatsApp is simulated** by the web chat; real onboarding (templates, approval) is out of scope.
- **Free-text places can reach the model.** Masking hides numbers and names, not place names in a sentence such as "deliver near the office in Koramangala". Free model tiers may train on prompts, which is one more reason the rules run first and address conversations skip the model.
- **The webhook is not used** as a source because the TMS team says it drops events.
- Hinglish and Tamil coverage in the rules is broad but not complete; unseen phrasings fall to the model, then to a safe default reply.

## What to measure in week one

Contacted %, resolved %, handover rate, time to resolve (median and p90), and the guard counters that must stay at zero: double-booked re-attempts, promises of money, messages after STOP. Review every handover and every wrong write-back with the desk, and compare the rescue rate against a holdout group that still gets calls.

See `docs/discovery.md` for the problem, users, metrics, scope and risks.
