# Discovery note: Dellivery NDR Rescue

## 1. Problem
About 18% of cash-on-delivery shipments fail on the first attempt (NDR). Dellivery's 40-person desk calls customers from a spreadsheet, reaches about 35%, and usually after the courier has marked the shipment for return. Each return-to-origin (RTO) costs the brand INR 150-200, and brands are leaving over it. Pilot-brand RTO rate today: 31%.

## 2. Users
| User | Need |
|---|---|
| **Customer** (English, Hinglish, Hindi, Tamil) | Fix the delivery fast, in their own language, with no calls. |
| **Desk agent** (lead: Fatima) | See every conversation, take over any of them, and receive only what the bot cannot solve. |
| **Head of ops** (Ritu) | See how many shipments were rescued and what each rescue costs. |
| **Courier and brand** | One clean re-attempt, never a duplicate; no promises made in the brand's name. |

## 3. Today's process
The courier marks the failure and the NDR appears in the TMS feed. Hours later a desk agent calls from a spreadsheet and updates the TMS by hand (re-attempt, address fix, payment mode or RTO). Unreached customers go to return.

Failure reasons in the pilot data (2,000 events): not reachable 38%, address issue 23%, future delivery requested 14%, refused 13%, COD not ready 12%.

## 4. Success metrics
Client targets for the 4-week pilot: RTO rate 31% to below 24%; re-attempt success above 70%; median time to resolve under 2 hours; first contact within 30 minutes; cost under INR 10 per rescued shipment.

How we measure them:
- *Contacted %* = NDRs with a first message / NDRs received.
- *Resolved %* = conversations ending in a confirmed write-back / contacted.
- *Rescued %* = shipments delivered after a bot-made re-attempt, address fix or prepaid switch / contacted (delivery status read from the TMS).
- *Time to resolve* = first message to write-back, median and p90.
- *Cost per rescue* = model and channel cost / rescued shipments.
- *Guards, all must be 0:* double-booked re-attempts, promises of money, messages after STOP. Also track the handover rate.

## 5. Scope
**In scope (5 days):** polling the NDR feed; one flow per reason code with the nine outcomes in the samples (re-attempt, address update, prepaid, RTO, no reply with one reminder then handover, polite close, redirect, no-promise reply, opt-out); per-message language detection; a TMS client with retries, backoff, rate limiting, pagination and idempotent writes; a per-shipment timeline; an ops console with filters, takeover and metrics; PII masking, a promise filter and STOP; a web chat, the eval hooks and an eval harness on the 300 samples.

**Non-scope:** real WhatsApp onboarding (a web chat stands in); voice calls; brand policy beyond a small config; console login and roles (single tenant for the pilot); the webhook as primary source, since the TMS team says it drops events.

## 6. Key design decisions
- The model only reads a message and returns structured fields, and only when the rules cannot. Code decides, validates and writes. The model never writes customer text or calls the TMS.
- Every write has an `Idempotency-Key` and a ledger entry. After a timeout or 5xx we read the shipment back before retrying, so a lost response cannot double-book.
- Dates are validated in code (today to 3 days ahead, IST, never Sunday); pincodes are checked with the TMS before an address is written.
- Phone numbers, emails, pincodes and names are masked before any prompt or log; addresses never reach the model.

## 7. Risks and mitigations
| Risk | Mitigation |
|---|---|
| Duplicate re-attempt | Idempotency keys, ledger, read-back, tests with lost responses |
| TMS 500s, 30 req/min limit | Backoff with jitter, shared token bucket |
| Promise of a refund or discount | Fixed templates plus an output filter in four languages |
| PII reaches the model provider | Masking before every prompt; address chats skip the model |
| Misparsed date or slot | Confirm back to the customer before writing |
| STOP mid-flow, or after booking | Checked first at every stage; opt-out written to the TMS |
| Cost above INR 10 per rescue | Rules first, small model, short prompts; model cost measured well under INR 1 per rescue |
| Bot spams | One reminder, then handover |

## 8. Week-1 rollout
Start with one brand and a share of its NDRs, keeping a holdout the desk still calls. Check the guards daily, review every handover and wrong write-back with the desk, and expand only when the guards are zero.
