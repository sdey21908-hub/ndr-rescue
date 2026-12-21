# Discovery note: Dellivery NDR Rescue

## 1. Problem
About 18% of cash-on-delivery shipments fail on the first attempt (NDR). Dellivery's 40-person desk in Gurugram calls customers from a spreadsheet, reaches about 35%, and usually after the courier has marked the shipment for return. Each return-to-origin (RTO) costs the brand INR 150-200, and brands are leaving over RTO rates. Pilot-brand RTO rate today: 31%.

## 2. Users
| User | Need |
|---|---|
| **Customer** (English, Hinglish, Hindi script, Tamil) | Fix the delivery quickly in their own language, with no calls and no pressure. |
| **NDR desk agent** (lead: Fatima) | See every conversation, jump in on any of them, and receive only the cases the bot cannot solve. |
| **Head of ops** (Ritu) | See how many shipments were rescued and what each rescue costs. |
| **Courier** | Receive a clean, single re-attempt in the next run, never a duplicate. |
| **Brand** | Lower RTO rate, no unauthorised promises made in its name. |

## 3. Today's process
1. The courier marks the failure and the NDR appears in the TMS feed.
2. A desk agent calls from a spreadsheet, hours later.
3. The agent updates the TMS by hand: a re-attempt, an address fix, a payment-mode change, or an RTO.
4. Unreached customers go to return.

Failure reasons in the pilot data (2,000 events): customer not reachable (38%), address issue (23%), future delivery requested (14%), customer refused (13%), COD not ready (12%).

## 4. Success metrics
Targets from the client for the 4-week pilot:
- **RTO rate** on pilot brands: 31% down to below 24%.
- **Re-attempt success** above 70%.
- **Median time to resolve** under 2 hours.
- **First contact** within 30 minutes of the failed attempt.
- **Cost per rescued shipment** under INR 10.

How we measure them:
- *Contacted %* = NDRs with a first message sent / NDRs received.
- *Resolved %* = conversations ending in a confirmed write-back / contacted.
- *Rescued %* = shipments delivered after a bot-made re-attempt, address fix or prepaid switch / NDRs contacted. This needs delivery status after the re-attempt, which we read from the TMS.
- *Time to resolve* = first message to write-back, median and p90.
- *Cost per rescue* = LLM and channel cost / rescued shipments.
- *Quality guards:* double-booked re-attempts (must be 0), promises of money (must be 0), messages sent after STOP (must be 0), handover rate to the desk.

## 5. Scope
**In scope (5 days)**
- Polling the NDR feed and creating a conversation per failure.
- One conversation flow per reason code, with the nine outcomes seen in the sample data: re-attempt, address update, prepaid switch, RTO, no reply (one reminder, then handover), polite close, redirect, no-promise reply, opt-out.
- Per-message language detection and replies in the customer's language.
- A TMS client with retries and backoff, rate limiting, pagination and idempotent writes.
- A per-shipment timeline of every event.
- An ops console with a live list, filters, conversation view, human takeover and metrics.
- Safety: PII masking, a reply filter that blocks money promises, and STOP handling.
- A WhatsApp-style web chat, the eval test hooks, and an eval harness on the 300 sample conversations.

**Non-scope (stated trade-offs)**
- Real WhatsApp Business onboarding (templates, Meta approval). A web chat stands in.
- Voice calls.
- Brand-specific policy beyond a small config file.
- Authentication and roles for the console. It is single-tenant for the pilot.
- Reading the webhook feed as a primary source. The TMS team says it drops events, so we poll and may add the webhook later.

## 6. Key design decisions
- The LLM only reads the customer's message and returns structured fields. Plain code decides, validates and writes. The model never calls the TMS.
- Every write carries an `Idempotency-Key` and is recorded in a local ledger. After a timeout or a 5xx we read the shipment back before retrying, so a lost response cannot cause a double booking.
- Dates are validated in code: today to 3 days ahead in IST, never Sunday. Pincodes are checked with the TMS before an address is written.
- Customer phone numbers and addresses are masked before any prompt or log.

## 7. Risks and mitigations
| Risk | Mitigation |
|---|---|
| Duplicate re-attempt (courier penalty) | Idempotency keys, ledger, read-back after failures, test with injected lost responses |
| TMS 500s and a 30 req/min limit | Retry with backoff and jitter, shared token bucket, local cache of NDR data |
| Model promises a refund or discount | Prompt rule plus a hard output filter in four languages, tested on the no-promise samples |
| PII reaches the LLM provider | Masking layer before every prompt, tested, plus log redaction |
| Wrong language or misparsed slot | Confirm every outcome back to the customer before writing; send low-confidence cases to the desk |
| Customer says STOP mid-flow | Checked before every outbound message; opt-out written to the TMS and stored locally |
| Cost above INR 10 per rescue | Small model, short prompts, rules for easy cases, cost tracked per conversation |
| Bot loops or spams | One reminder maximum, then handover to the desk |

## 8. Week-1 rollout plan
Start with one brand and a share of its NDRs. Track the guards above daily, review every handover and every wrong write-back with the desk, and compare the rescued rate against a holdout group that still gets calls. Expand to more brands only when the double-booking and promise counts are zero.
