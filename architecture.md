# InsureFlow system architecture

## Principles

1. **Events are facts.** Producers publish immutable events; nothing calls another component directly.
2. **The log is the source of truth.** Claims, alerts, notifications and dispatches are a projection of the event log (`backend/src/projections/claimsProjection.ts`). Replaying the log rebuilds identical state.
3. **Every flow is traceable.** Each event carries a `correlationId` (shared by the whole flow, e.g. one claim) and a `causationId` (the event that caused it), so the UI can draw the full causation tree.
4. **Failures are isolated.** Each subscriber is a separate delivery with its own retries. After 3 failed attempts the delivery goes to the dead-letter queue and the rest of the flow continues.
5. **Security is a consumer, not a gate.** The fraud detector subscribes to the same stream and publishes `fraud.suspected`; a separate handler decides to put the claim on hold.

## Pipeline

```mermaid
sequenceDiagram
    participant P as Producer (UI / ESP32)
    participant A as API
    participant B as Event bus
    participant R as Read model
    participant H as Handlers
    participant Q as Dead-letter queue

    P->>A: command (HTTP)
    A->>A: validate input
    A->>B: publish(event)
    B-->>P: 202 Accepted
    B->>R: apply(event)
    loop each subscriber
        B->>H: deliver(event)
        alt success
            H->>B: emit follow-up events (same correlationId)
        else fails 3× (150 ms, 300 ms backoff)
            B->>Q: dead letter
            B->>B: publish system.dead_lettered
        end
    end
    B-->>P: Server-Sent Events to the live UI
```

## Components

| Component | File | Responsibility |
| :--- | :--- | :--- |
| Event bus | `events/eventBus.ts` | Ordered log + FIFO queue, subscriptions (including `*`), retries, DLQ, chaos faults |
| Read model | `projections/claimsProjection.ts` | Pure reducer from events to state; `rebuild()` and `fingerprint()` for replay |
| Handlers | `insureflow.ts` | policy-verifier, risk-screener, fraud-detector, risk-escalation, telematics-claim-opener, customer-notifier, email-gateway |
| Fraud rules | `security/fraudDetector.ts` | Claim rules (velocity, duplicates, copy-paste, dates) and telemetry rules (impossible travel, replay, flood) |
| API | `server.ts` | Input validation, commands, read endpoints, SSE stream, ops endpoints |
| UI | `src/` | React live dashboard subscribed to `/api/stream` |
