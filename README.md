# InsureFlow: event-driven car insurance claims

InsureFlow processes car insurance claims without a single direct call between components. A customer form, a staff button or an **ESP32 crash sensor in the car** publishes an event. Independent handlers react to it, and a **fraud & threat detector** watches the same stream in real time.

![Live events view](docs/screenshots/live.png)

## What it shows

| Event-driven architecture | Security | Hardware |
| :--- | :--- | :--- |
| Event bus with an ordered queue and named subscribers | 8 fraud & threat rules running as an event consumer | ESP32 crash sensor → `accident.detected` |
| Correlation and causation IDs: follow one claim end to end | Risky claims are put on hold automatically | Emergency dispatch → ESP32 police light + siren |
| Retries with exponential backoff, then a dead-letter queue | Claims with risk score ≥ 60 cannot be approved | GPS-spoofing and replay attacks are detected |
| Event sourcing: all state is rebuilt by replaying the log | Input validation on every producer endpoint | Works with Wokwi over HTTPS |
| Live UI over Server-Sent Events | Chaos test: take a service down, nothing is lost | |

## Architecture

```mermaid
flowchart LR
    subgraph Producers
        C[Customer portal]
        S[Staff desk]
        D[ESP32 crash sensor]
    end

    C & S & D -->|command| API[Express API<br/>validation]
    API -->|publish| BUS[(Event bus<br/>ordered log + queue)]

    BUS --> RM[Read model<br/>claims · alerts · dispatches]
    BUS --> PV[policy-verifier]
    BUS --> RS[risk-screener]
    BUS --> FD[fraud-detector]
    BUS --> TC[telematics-claim-opener]
    BUS --> CN[customer-notifier]
    BUS --> EG[email-gateway]

    PV & RS & FD & TC & CN -.->|emit follow-up events| BUS
    FD -.->|fraud.suspected| RE[risk-escalation] -.->|claim_flagged| BUS

    EG -->|fails 3×| DLQ[(Dead-letter queue)]
    BUS -->|SSE /api/stream| UI[Live dashboard]
    RM -->|GET /api/dispatch-latest| D2[ESP32 dispatch alert]
```

**The life of one event**

1. A producer sends a command. The API validates it and publishes **one immutable event**, such as `claim_submitted`.
2. The bus appends it to the event log with an ID, a sequence number, a **correlation ID** (shared by the whole flow) and a **causation ID** (the event that caused it).
3. The **read model** is updated from the event. Claims, alerts and notifications are never edited directly.
4. Every subscribed handler gets its own delivery. A handler can emit follow-up events, and a failing handler is **retried 3 times** (150 ms, 300 ms backoff), then sent to the **dead-letter queue**, without blocking the other handlers.
5. The UI receives every event live over **Server-Sent Events**.

Example: one ESP32 crash produces this chain (from the claim's *Event chain* panel):

```
accident.detected                     ESP32
├─ claim_submitted                    telematics-claim-opener
│  └─ policy_verified                 policy-verifier
├─ emergency.dispatched               telematics-claim-opener
└─ fraud.suspected                    fraud-detector      (only if a rule fires)
   └─ claim_flagged                   risk-escalation
```

## Fraud & threat detection

The detector is a normal subscriber. It never blocks the flow: it publishes `fraud.suspected`, adds to the claim's risk score, and `risk-escalation` puts high and critical findings on hold.

| Rule | Checks | Severity | Catches |
| :--- | :--- | :--- | :--- |
| `CLAIM_VELOCITY` | claims | high | 3+ claims on one policy within 30 days |
| `DUPLICATE_CLAIM` | claims | high | Same vehicle and accident date claimed twice |
| `COPY_PASTE_DESCRIPTION` | claims | medium | Identical story on a different policy (fraud ring) |
| `FUTURE_ACCIDENT_DATE` | claims | high | Accident date in the future |
| `LATE_REPORTING` | claims | low | Reported 90+ days after the accident |
| `IMPOSSIBLE_TRAVEL` | ESP32 | critical | Car "moved" faster than 300 km/h between two reports (spoofed GPS) |
| `TELEMETRY_REPLAY` | ESP32 | high | Sequence number went backwards within 2 minutes (replayed message) |
| `DEVICE_FLOOD` | ESP32 | medium | 5+ crash reports from one car within 60 seconds |

![Fraud & threats view](docs/screenshots/security.png)

## Reliability

- **Chaos test**: on the *Reliability* page, take the e-mail gateway offline and file a claim. The claim is still verified and screened; only the e-mail lands in the dead-letter queue. Bring it back and press *Retry*: the delivery succeeds and `system.dead_letter_recovered` is published.
- **Replay**: *Rebuild from events* throws the read model away and rebuilds it from the log, then checks that the result is identical.
- **Persistence**: the event log and DLQ are saved to `backend/data.json`; on restart the state is rebuilt from the log.

![Reliability view](docs/screenshots/reliability.png)

## Run it

Requires Node.js 20+.

```bash
npm run setup      # installs the UI and the backend
npm run dev:all    # API on http://localhost:4000, UI on http://localhost:5173
npm test           # backend tests (event bus, pipeline, fraud rules, replay)
```

Open http://localhost:5173 and use **Try it** on the *Live events* page:

| Scenario | What happens |
| :--- | :--- |
| Valid claim | `POL-8841`, 12 500 zł → verified, Under Review, customer notified |
| High-value claim | 55 000 zł → flagged by `risk-screener` |
| Invalid policy | `INVALID-99` → rejected automatically |
| ESP32 crash | `accident.detected` → emergency dispatch + automatic claim |
| Fraud ring | `CLAIM_VELOCITY`, `DUPLICATE_CLAIM` and `COPY_PASTE_DESCRIPTION` fire |
| GPS spoofing attack | `IMPOSSIBLE_TRAVEL` (Warsaw → Berlin in 4 s) and `TELEMETRY_REPLAY` fire |

## Hardware (ESP32 in Wokwi)

| Device | Role | Event | Endpoint |
| :--- | :--- | :--- | :--- |
| Crash sensor: CRASH/SOS button (interrupt, GPIO 14), G-force slider (GPIO 34) | producer | `accident.detected` | `POST /api/accident-events` |
| Dispatch alert: red/blue LEDs (GPIO 4/5), buzzer (GPIO 25) | consumer | `emergency.dispatched` | `GET /api/dispatch-latest` (polling) |
| Branch kiosk | producer | `kiosk.request.created` | `POST /api/kiosk-events` |

- Crash sensor simulation: https://wokwi.com/projects/481222649888585729
- Sketches are in [`producer/`](producer/). To reach a local backend from Wokwi, expose port 4000 with a tunnel (for example `cloudflared tunnel --url http://localhost:4000`) and put the URL in the sketch, or paste Serial Monitor lines into `node producer/bridge.js`.

## API

| Method | Path | Purpose |
| :--- | :--- | :--- |
| `GET` | `/api/stream` | Live events (Server-Sent Events) |
| `GET` | `/api/state` | Read model: claims, alerts, dispatches, DLQ |
| `GET` | `/api/events?correlationId=` | Event log, optionally one flow |
| `GET` | `/api/claims/:id/timeline` | All events of one claim |
| `GET` | `/api/catalog` | Events, handlers, fraud rules, scenarios |
| `POST` | `/api/claims` | File a claim |
| `POST` | `/api/claims/:id/assign` · `/documents` · `/decision` · `/pay` | Staff and customer actions |
| `POST` | `/api/accident-events` · `/api/kiosk-events` | ESP32 producers |
| `GET` | `/api/dispatch-latest` | ESP32 consumer |
| `POST` | `/api/dlq/:id/retry` | Retry a dead letter |
| `POST` | `/api/admin/faults` · `/replay` · `/scenarios/:id` · `/reset` | Chaos test, replay, demo, reset |

## Project structure

```
backend/src/
  events/eventBus.ts               event bus: queue, subscribers, retries, DLQ, chaos faults
  events/types.ts                  event envelope and catalog
  projections/claimsProjection.ts  read model built only from events (+ replay)
  security/fraudDetector.ts        fraud & threat rules
  insureflow.ts                    all handlers wired to the bus
  scenarios.ts                     one-click demo scenarios
  server.ts                        REST API + SSE stream
backend/tests/                     vitest suite
src/                               React + Tailwind live dashboard
producer/                          ESP32 sketches and serial bridge
events.md                          event catalog
architecture.md                    architecture notes
```

See [events.md](events.md) for every event and its payload.
