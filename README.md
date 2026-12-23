# NDR Rescue

Saves failed cash-on-delivery shipments. When a delivery fails, the agent messages the customer, fixes the problem (new slot, address, prepaid or return) and writes it to the TMS **exactly once**.

**Live demo:** https://ndr-rescue-pl8i.onrender.com (Ops console and Customer chat)

## Try it in one minute

1. Open **Customer chat**, enter an open NDR shipment number (AWB) and press **Start**.
2. Pick a language, type `tomorrow morning`, then `yes`.
3. Answer "Is your issue resolved?", then open **Ops console** to see the chat and timeline.

## Highlights

- **Four languages:** English, Hinglish, Hindi and Tamil.
- **No double bookings:** deterministic idempotency key, ledger, and read-back after a lost response.
- **Code decides, AI only reads:** Gemini classifies messages the rules can't read, on masked text. It never writes replies or calls the TMS.
- **Safe by design:** STOP is honoured, money promises are filtered, and every booking needs the customer's confirmation.
- **Tested:** 77 tests; 300/300 on the sample conversations with zero promise violations. The rules were tuned on these samples, so expect less on new phrasing.
- **Cheap:** model cost is at most about ₹0.04 per rescue at deliberately high assumed prices (target: under ₹10). WhatsApp fees are not included.

## Feature status

| Feature | Status |
|---|---|
| TMS client: retries, rate limit, pagination, idempotent writes | Done |
| Re-attempt, address update, prepaid, return, opt-out | Done |
| Reminder, then handover to the desk | Done |
| Ops console: filters, one row per shipment, timeline, metrics | Done |
| Takeover: a yes from operator or customer resolves the case (console only, no TMS write) | Done |
| Customer chat: language choice, order details, "is it resolved?" | Done |
| Pincode check, per-brand actions and languages, eval harness | Done |
| Feed poller | Done, off by default (`POLL=1`) |
| Per-brand tone, real WhatsApp, voice, console login, database | Not built |

## Setup

Needs Node 20+.

```bash
npm install
cp .env.example .env    # add your TMS_KEY; GEMINI_API_KEY is optional
set -a; source .env; set +a
npm start               # http://localhost:3000
npm test
```

All settings are listed in [`.env.example`](.env.example). Run the eval from the folder containing `sample_conversations.jsonl`: `npx tsx <repo>/scripts/eval.ts`.

## Test logins

None. The console and chat are open. The test endpoints take a TMS sandbox key in the request body:

- `POST /api/eval/conversations` with `{awb, tms_api_key}`
- `POST /api/eval/conversations/:id/messages` with `{text}`

These open in the customer's own language and don't ask the "resolved?" question.

## AI usage log

| Stage | Tool | Used for |
|---|---|---|
| Build | Claude (Anthropic) | Architecture, code, tests, scripts, debugging and documents. I ran the commands, reviewed the results and decided what to keep. |
| Runtime | Gemini Flash-Lite | Classifying messages the rules can't read, on masked text. |

API keys are kept in `.env` and Render, not in the repo.

## Limits

State is in memory, so a restart clears the console. There is no console login, and WhatsApp is simulated.

## More

- [ARCHITECTURE.md](ARCHITECTURE.md): diagram, data model, trade-offs
- [docs/discovery.md](docs/discovery.md): problem, users, metrics, scope, risks
