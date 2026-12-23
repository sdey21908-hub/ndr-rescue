# Architecture

## Diagram

```mermaid
flowchart LR
  TMS[(Mock TMS)] -- "poll NDRs" --> POLL[Poller]
  POLL --> ORCH[Orchestrator]
  CHAT[Web chat / eval hooks] -- "customer message" --> ORCH
  ORCH --> AGENT["Agent (pure state machine)"]
  AGENT -- "unreadable message, masked text" --> LLM[Gemini, optional]
  LLM -- "enum fields only" --> AGENT
  AGENT -- "actions" --> EXEC[Executor]
  EXEC -- "idempotent write + read-back" --> TMS
  EXEC --> LEDGER[(Write ledger)]
  ORCH --> CONSOLE[Ops console]
  CONSOLE -- "takeover / desk message" --> ORCH
```

## How a message flows

1. The poller (or the eval start hook) reads an NDR and creates a conversation. The opening message depends on the reason code and the customer's language.
2. A customer message reaches the orchestrator, which calls the agent.
3. The agent is a pure function: `(state, text) -> (new state, replies, actions)`. It checks STOP first, then reads the message with rules. Only a message the rules cannot read, in a non-address conversation, goes to the model, as masked text, and the model returns enum fields.
4. Code validates dates (today to 3 days ahead in IST, never Sunday) and pincodes (TMS lookup), then asks the customer to confirm.
5. After "yes", the agent emits one action. The executor writes it to the TMS with an `Idempotency-Key`, checks the shipment afterwards if the response was lost, and records the write in the ledger.
6. Replies go back only after the write finishes, so the eval hook returns after the write-back.
7. Every step is appended to the per-shipment timeline, which the console shows.

## Data model

All state is in memory (see trade-offs).

| Record | Fields |
|---|---|
| Conversation | id, awb, brand, city, messages[], timeline[], takenOver, startedAt, resolvedAt, outcome, state, TMS client |
| ConvState | awb, reason, brand, name, lang, stage, pending, reminderSent, collected {date, slot, line1, landmark, pincode} |
| Stage | awaiting_info, awaiting_confirm, done, closed, opted_out, handover |
| Action | reattempt {date, slot}, address {line1, landmark, pincode}, prepaid, rto {reason}, opt_out, handover {why} |
| Ledger entry | key `awb:action:hash(params)` with no timestamp, status, TMS response |
| Brand config | allowedActions[], languages[] (default: everything allowed) |

## Key decisions

- **Code decides, the model reads.** The model never writes customer text, never sees addresses and never calls the TMS. Replies come from fixed templates, so the no-promise filter can be tested on every one.
- **Idempotency by construction.** The key has no timestamp, so a retry of the same action is the same request. A different date is a new action with a new key, which is how a customer correction after booking works.
- **Confirm before write.** No outcome is written until the customer says yes.
- **Poll, not webhook.** The TMS team says the webhook drops events.
- **TMS limits respected.** A shared token bucket (25 per minute), retries with backoff and jitter, and `Retry-After` support.

## Trade-offs

| Chosen | Cost | Alternative in production |
|---|---|---|
| In-memory state | A restart loses conversations and the local ledger; the TMS key and read-back still prevent double booking | Postgres plus a write queue |
| Rules first, model second | Unseen phrasings can fall to a safe default reply | Wider rule coverage from real conversations |
| Fixed templates | No tone variation per brand | Reviewed per-brand template sets |
| Web chat instead of WhatsApp | No real channel | WhatsApp Business API with approved templates |
| No console login | Not safe for real customer data | SSO and roles |
