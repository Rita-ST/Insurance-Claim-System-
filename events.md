# InsureFlow Domain Events Catalog

| Event Name | Purpose | Producer | Handler(s) | Post-Processing Action |
| :--- | :--- | :--- | :--- | :--- |
| claim_submitted | Initiates claim lifecycle | Customer Form / API | Policy & Risk Handler | Emits policy_verified or policy_verification_failed, and optionally claim_flagged |
| policy_verified | Confirms policy format (POL-XXXX) | Policy Handler | Claim Status Handler | Moves status to Under Review and emits customer_notified |
| policy_verification_failed | Flags invalid policy numbers | Policy Handler | Rejection Handler | Moves status to Rejected and emits customer_notified |
| document_uploaded | Attaches accident evidence | Customer / Staff UI | Document Handler | Appends file metadata to claim record |
| claim_flagged | Flags high-value (>40 000 zł) or brief claims | Risk Handler | Risk Status Handler | Sets status to Flagged with audit reason |
| adjuster_assigned | Assigns a specialist to review | Staff Dashboard | Assignment Handler | Saves adjuster name and emits customer_notified |
| claim_approved | Approves claim for payout | Staff Dashboard | Approval Handler | Sets status to Approved and emits customer_notified |
| claim_rejected | Denies claim after review | Staff Dashboard | Rejection Handler | Sets status to Rejected and emits customer_notified |
| customer_notified | Logs customer status alerts | Multiple Handlers | Notification Handler | Persists alert to customer notification inbox |
| payment_processed | Records payout on approved claims | Staff Payment Action | Payment Handler | Sets status to Paid, records ref, emits customer_notified |

## Hardware (ESP32) events

| Event Name | Purpose | Producer | Handler(s) | Post-Processing Action |
| :--- | :--- | :--- | :--- | :--- |
| accident.detected | Reports a car crash or SOS press with GPS position | ESP32 crash/SOS sensor (`POST /api/accident-events`) | Accident Handler | Logs the event and emits claim_submitted (automatic emergency claim) |
| emergency.dispatched | Tells the dispatch device that help is on the way | Backend (`GET /api/dispatch-latest`) | ESP32 dispatch alert | Flashes red/blue LEDs, plays the siren buzzer, prints the event |

Example payloads:

```json
{"event":"accident.detected","vehicleId":"CAR-PL-409","seq":1,"trigger":"manual_sos_button","impactSeverity":42,"lat":52.2297,"lng":21.0122}
```

```json
{"hasEvent":true,"eventId":"<id>","event":"emergency.dispatched","claimId":"CLM-911","policeNotified":true,"lat":52.2297,"lng":21.0122,"etaMin":6}
```
