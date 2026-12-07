# InsureFlow domain events catalog

Every event travels in the same envelope:

```json
{
  "id": "EVT-B532ED4F",
  "seq": 48,
  "name": "policy_verified",
  "timestamp": "2026-12-06T21:25:51.120Z",
  "correlationId": "COR-7B79EF03",
  "causationId": "EVT-1A2B3C4D",
  "source": "handler",
  "emittedBy": "policy-verifier",
  "status": "processed",
  "deliveries": [{ "handler": "customer-notifier", "status": "processed", "attempts": 1 }],
  "payload": { "claimId": "CLM-59A7BA", "policyNumber": "POL-8841" }
}
```

`source` is one of `customer`, `staff`, `device`, `handler` or `system`.

## Claim lifecycle

| Event Name | Purpose | Producer | Handler(s) | Post-Processing Action |
| :--- | :--- | :--- | :--- | :--- |
| claim_submitted | Starts a claim | Customer form / telematics-claim-opener | policy-verifier, risk-screener, fraud-detector | Emits policy_verified or policy_verification_failed, maybe claim_flagged / fraud.suspected |
| policy_verified | Policy format is valid (POL-XXXX) | policy-verifier | customer-notifier | Status → Under Review |
| policy_verification_failed | Policy number is invalid | policy-verifier | customer-notifier | Status → Rejected |
| document_uploaded | Evidence attached | Customer / staff | — | Added to the claim |
| claim_flagged | Claim put on hold | risk-screener, risk-escalation | — | Status → Flagged, reason recorded |
| adjuster_assigned | Specialist assigned | Staff | customer-notifier | Adjuster saved |
| claim_approved | Approved for payout (blocked if risk ≥ 60) | Staff | customer-notifier | Status → Approved |
| claim_rejected | Denied after review | Staff | customer-notifier | Status → Rejected |
| payment_processed | Payout sent (Approved claims only) | Staff | customer-notifier | Status → Paid, reference saved |
| customer_notified | Message for the customer | customer-notifier | email-gateway | Added to the notification inbox, e-mail sent |

## Hardware (ESP32) events

| Event Name | Purpose | Producer | Handler(s) | Post-Processing Action |
| :--- | :--- | :--- | :--- | :--- |
| accident.detected | Reports a car crash or SOS press with GPS position | ESP32 crash/SOS sensor (`POST /api/accident-events`) | telematics-claim-opener, fraud-detector | Emits claim_submitted (automatic emergency claim) and emergency.dispatched |
| emergency.dispatched | Tells the dispatch device that help is on the way | telematics-claim-opener (read by `GET /api/dispatch-latest`) | ESP32 dispatch alert | Flashes red/blue LEDs, plays the siren buzzer, prints the event |
| kiosk.request.created | Ticket from a branch kiosk | ESP32 kiosk (`POST /api/kiosk-events`) | — | Logged |

Example payloads:

```json
{"event":"accident.detected","vehicleId":"CAR-PL-409","seq":1,"trigger":"manual_sos_button","impactSeverity":42,"lat":52.2297,"lng":21.0122}
```

```json
{"hasEvent":true,"eventId":"<id>","event":"emergency.dispatched","claimId":"CLM-911","policeNotified":true,"lat":52.2297,"lng":21.0122,"etaMin":6}
```

## Security events

| Event Name | Purpose | Producer | Handler(s) | Post-Processing Action |
| :--- | :--- | :--- | :--- | :--- |
| fraud.suspected | A fraud or threat rule fired | fraud-detector | risk-escalation | Alert recorded, claim risk score raised; high/critical → claim_flagged |

```json
{"ruleId":"IMPOSSIBLE_TRAVEL","severity":"critical","score":60,"reason":"CAR-PL-777 \"moved\" 517 km in 0.1 min","claimId":"CLM-4F884C","vehicleId":"CAR-PL-777","triggerEventId":"EVT-…"}
```

## Platform events

| Event Name | Purpose | Producer | Post-Processing Action |
| :--- | :--- | :--- | :--- |
| system.dead_lettered | A handler failed 3 times | Event bus | Entry added to the dead-letter queue |
| system.dead_letter_recovered | A dead letter was retried successfully | Event bus | Entry removed from the dead-letter queue |

## Connected car events (MQTT)

| Event Name | Purpose | Producer | Handler(s) | Post-Processing Action |
| :--- | :--- | :--- | :--- | :--- |
| driving.harsh_braking | Hard braking detected | Telematics box (MPU6050) | — | Counted per vehicle (driving behaviour) |
| device.online | Device started sending | Device gateway | — | Device marked online |
| device.offline | No heartbeat for 45 s | Device gateway | — | Security alert DEVICE_OFFLINE |
| device.message_rejected | Bad signature, replay, old timestamp or unknown device | Device gateway | — | Security alert, no claim opened |
| claim.status (MQTT only) | Claim status for the driver | driver-display handler | Driver display | Shown on the OLED |