import path from 'node:path';
import { randomUUID } from 'node:crypto';
import express, { type Request, type Response } from 'express';
import cors from 'cors';
import { createInsureFlow } from './insureflow';
import type { BusNotification } from './events/eventBus';
import { EVENT_NAMES, type DomainEvent } from './events/types';
import { RULES } from './security/fraudDetector';
import { runScenario, SCENARIOS } from './scenarios';
import { startMqttBridge } from './devices/mqttBridge';
import { DEVICES, MQTT_PREFIX, topics } from './devices/registry';
import { MAX_SKEW_SEC, OFFLINE_AFTER_MS } from './devices/gateway';
import { SIMULATIONS, simulateDevice, type Simulation } from './devices/simulator';

// ─── Live stream (Server-Sent Events) ────────────────────────────────────────
const clients = new Set<Response>();
const broadcast = (n: BusNotification | { type: 'faults'; faults: string[] }) => {
  const data = `data: ${JSON.stringify(n)}\n\n`;
  for (const res of clients) res.write(data);
};

const flow = createInsureFlow({
  dataFile: process.env.DATA_FILE ?? path.join(__dirname, '../data.json'),
  onChange: broadcast,
});
const { bus } = flow;
const mqttBridge = startMqttBridge(flow.gateway);

const app = express();
app.use(cors());
app.use(express.json({ limit: '32kb' }));

// ─── Small validation helpers ────────────────────────────────────────────────
type Rule = { required?: boolean; max?: number; pattern?: RegExp; number?: { min: number; max: number } };
function validate(body: any, rules: Record<string, Rule>): string[] {
  const errors: string[] = [];
  for (const [field, r] of Object.entries(rules)) {
    const v = body?.[field];
    if (v === undefined || v === null || v === '') {
      if (r.required) errors.push(`${field} is required`);
      continue;
    }
    if (r.number) {
      const n = Number(v);
      if (!Number.isFinite(n) || n < r.number.min || n > r.number.max)
        errors.push(`${field} must be a number between ${r.number.min} and ${r.number.max}`);
      continue;
    }
    if (typeof v !== 'string') errors.push(`${field} must be text`);
    else if (r.max && v.length > r.max) errors.push(`${field} is too long (max ${r.max})`);
    else if (r.pattern && !r.pattern.test(v)) errors.push(`${field} has an invalid format`);
  }
  return errors;
}
const bad = (res: Response, errors: string[]) => res.status(400).json({ error: errors.join('; '), errors });

const claimOr404 = (req: Request, res: Response) => {
  const claim = flow.model.claims.get(String(req.params.id));
  if (!claim) res.status(404).json({ error: 'Claim not found' });
  return claim;
};

const stateView = () => {
  const m = flow.model;
  return {
    claims: [...m.claims.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    notifications: m.notifications.slice(0, 100),
    alerts: m.alerts,
    dispatches: m.dispatches.slice(0, 20),
    deadLetters: bus.deadLetters,
    faults: bus.faultsActive(),
    devices: flow.gateway.devices(),
    vehicles: [...m.vehicles.values()],
    mqtt: mqttBridge.status,
    stats: {
      events: bus.log.length,
      deadLetters: bus.deadLetters.length,
      alerts: m.alerts.length,
      flagged: [...m.claims.values()].filter((c) => c.status === 'Flagged').length,
    },
  };
};

// ─── Read side ───────────────────────────────────────────────────────────────
app.get('/', (_req, res) =>
  res.json({ status: 'ok', service: 'InsureFlow EDP Backend', docs: 'see README.md', stream: '/api/stream' }),
);
app.get('/api/state', (_req, res) => res.json(stateView()));

app.get('/api/events', (req, res) => {
  const { correlationId, name } = req.query;
  const limit = Math.min(Number(req.query.limit) || 200, 1000);
  let events: DomainEvent[] = bus.log;
  if (correlationId) events = events.filter((e) => e.correlationId === correlationId);
  if (name) events = events.filter((e) => e.name === name);
  res.json(events.slice(-limit).reverse());
});

app.get('/api/claims/:id/timeline', (req, res) => {
  const claim = claimOr404(req, res);
  if (!claim) return;
  res.json({ claim, events: bus.log.filter((e) => e.correlationId === claim.correlationId) });
});

app.get('/api/catalog', (_req, res) =>
  res.json({ events: EVENT_NAMES, handlers: bus.handlers(), fraudRules: RULES, scenarios: SCENARIOS }),
);

app.get('/api/stream', (req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });
  res.write(`data: ${JSON.stringify({ type: 'hello', events: bus.log.slice(-60) })}\n\n`);
  clients.add(res);
  const ping = setInterval(() => res.write(': ping\n\n'), 15000);
  req.on('close', () => {
    clearInterval(ping);
    clients.delete(res);
  });
});

// ─── Commands (event producers) ──────────────────────────────────────────────
app.post('/api/claims', (req, res) => {
  const errors = validate(req.body, {
    customerName: { required: true, max: 80 },
    customerEmail: { required: true, max: 120, pattern: /^[^\s@]+@[^\s@]+\.[^\s@]+$/ },
    policyNumber: { required: true, max: 20 },
    vehicleReg: { max: 15 },
    accidentDate: { required: true, pattern: /^\d{4}-\d{2}-\d{2}$/ },
    description: { required: true, max: 2000 },
    estimatedAmount: { required: true, number: { min: 1, max: 5_000_000 } },
    documentName: { max: 120 },
  });
  if (errors.length) return bad(res, errors);

  const b = req.body;
  const claimId = `CLM-${randomUUID().slice(0, 6).toUpperCase()}`;
  const evt = bus.publish(
    'claim_submitted',
    {
      claimId,
      channel: 'web',
      customerName: b.customerName.trim(),
      customerEmail: b.customerEmail.trim(),
      policyNumber: b.policyNumber.trim().toUpperCase(),
      vehicleReg: (b.vehicleReg ?? '').trim().toUpperCase(),
      accidentDate: b.accidentDate,
      description: b.description.trim(),
      estimatedAmount: Number(b.estimatedAmount),
    },
    { source: 'customer' },
  );
  if (b.documentName) {
    bus.publish(
      'document_uploaded',
      { claimId, fileName: b.documentName },
      { correlationId: evt.correlationId, causationId: evt.id, source: 'customer' },
    );
  }
  res.status(202).json({ accepted: true, claimId, correlationId: evt.correlationId, eventId: evt.id });
});

const staffCommand =
  (handler: (req: Request, res: Response, claim: any) => void) => (req: Request, res: Response) => {
    const claim = claimOr404(req, res);
    if (claim) handler(req, res, claim);
  };
const meta = (claim: any, source: 'staff' | 'customer' = 'staff') => ({ correlationId: claim.correlationId, source });

app.post(
  '/api/claims/:id/documents',
  staffCommand((req, res, claim) => {
    const errors = validate(req.body, { fileName: { required: true, max: 120 } });
    if (errors.length) return bad(res, errors);
    const evt = bus.publish('document_uploaded', { claimId: claim.id, fileName: req.body.fileName }, meta(claim, 'customer'));
    res.status(202).json({ accepted: true, eventId: evt.id });
  }),
);

app.post(
  '/api/claims/:id/assign',
  staffCommand((req, res, claim) => {
    const errors = validate(req.body, { adjusterName: { required: true, max: 60 } });
    if (errors.length) return bad(res, errors);
    const evt = bus.publish('adjuster_assigned', { claimId: claim.id, adjusterName: req.body.adjusterName }, meta(claim));
    res.status(202).json({ accepted: true, eventId: evt.id });
  }),
);

app.post(
  '/api/claims/:id/decision',
  staffCommand((req, res, claim) => {
    const { decision, reason } = req.body ?? {};
    if (decision !== 'approve' && decision !== 'reject') return bad(res, ['decision must be "approve" or "reject"']);
    if (['Rejected', 'Paid'].includes(claim.status)) return bad(res, [`Claim is already ${claim.status}`]);
    if (decision === 'approve' && claim.riskScore >= 60)
      return bad(res, [`Blocked: risk score ${claim.riskScore} ≥ 60. Clear the security alerts first.`]);
    const evt =
      decision === 'approve'
        ? bus.publish('claim_approved', { claimId: claim.id }, meta(claim))
        : bus.publish('claim_rejected', { claimId: claim.id, reason: String(reason ?? '').slice(0, 200) }, meta(claim));
    res.status(202).json({ accepted: true, eventId: evt.id });
  }),
);

app.post(
  '/api/claims/:id/pay',
  staffCommand((_req, res, claim) => {
    if (claim.status !== 'Approved') return bad(res, ['Payment is only allowed for Approved claims.']);
    const reference = `PAY-${randomUUID().slice(0, 8).toUpperCase()}`;
    const evt = bus.publish('payment_processed', { claimId: claim.id, amount: claim.estimatedAmount, reference }, meta(claim));
    res.status(202).json({ accepted: true, eventId: evt.id, reference });
  }),
);

// ─── Hardware producers / consumers (ESP32 via Wokwi) ────────────────────────
app.post('/api/accident-events', (req, res) => {
  const b = req.body ?? {};
  const errors = validate(b, {
    vehicleId: { required: true, max: 20, pattern: /^[A-Z0-9-]+$/ },
    trigger: { max: 30 },
    impactSeverity: { number: { min: 0, max: 100 } },
    lat: { required: true, number: { min: -90, max: 90 } },
    lng: { required: true, number: { min: -180, max: 180 } },
    seq: { number: { min: 0, max: 1e9 } },
  });
  if (errors.length) return bad(res, errors);
  const evt = bus.publish(
    'accident.detected',
    {
      vehicleId: b.vehicleId,
      seq: Number(b.seq ?? 0),
      trigger: b.trigger ?? 'high_g_impact',
      impactSeverity: Number(b.impactSeverity ?? 80),
      lat: Number(b.lat),
      lng: Number(b.lng),
    },
    { source: 'device' },
  );
  res.status(202).json({ accepted: true, event: { id: evt.id, name: evt.name, correlationId: evt.correlationId } });
});

// Consumer ESP32 polls this for the newest emergency.dispatched event.
app.get('/api/dispatch-latest', (_req, res) => {
  const d = flow.model.dispatches[0];
  if (!d) return res.json({ hasEvent: false });
  res.json({
    hasEvent: true,
    eventId: d.eventId,
    event: 'emergency.dispatched',
    claimId: d.claimId,
    policeNotified: true,
    lat: d.lat,
    lng: d.lng,
    etaMin: d.etaMin,
  });
});

app.post('/api/kiosk-events', (req, res) => {
  const { kioskId = 'branch-desk-01', ticket, requestType, priority = 'normal' } = req.body ?? {};
  const errors = validate({ ticket, requestType }, { ticket: { required: true, max: 20 }, requestType: { required: true, max: 40 } });
  if (errors.length) return bad(res, errors);
  const evt = bus.publish(
    'kiosk.request.created',
    { kioskId: String(kioskId).slice(0, 40), ticket, requestType, priority, summary: `[${kioskId}] Ticket ${ticket}: ${requestType}` },
    { source: 'device' },
  );
  res.status(202).json({ accepted: true, event: { id: evt.id, name: evt.name } });
});

// Signed device messages over HTTP (same format and checks as MQTT).
// Handy for testing with curl:  curl -X POST --data-binary @msg.txt localhost:4000/api/devices/messages
app.post('/api/devices/messages', express.text({ type: '*/*', limit: '4kb' }), (req, res) => {
  const result = flow.gateway.handle(typeof req.body === 'string' ? req.body : '');
  res.status(result.ok ? 202 : 401).json(result);
});

app.get('/api/devices', (_req, res) =>
  res.json({
    mqtt: mqttBridge.status,
    topics: { carEvents: topics.carEvents(), display: topics.display('<carId>'), prefix: MQTT_PREFIX },
    rules: { maxSkewSec: MAX_SKEW_SEC, offlineAfterS: OFFLINE_AFTER_MS / 1000 },
    devices: flow.gateway.devices(),
    registered: DEVICES.map(({ key: _key, ...d }) => d),
  }),
);

// Demo: send messages through the gateway exactly like the ESP32 (or like an attacker).
app.post('/api/admin/simulate-device/:kind', (req, res) => {
  const kind = String(req.params.kind) as Simulation;
  if (!SIMULATIONS.includes(kind)) return res.status(404).json({ error: `Use one of: ${SIMULATIONS.join(', ')}` });
  res.json(simulateDevice(flow.gateway, kind));
});

// ─── Reliability & ops ───────────────────────────────────────────────────────
app.post('/api/dlq/:id/retry', async (req, res) => {
  const result = await bus.retryDeadLetter(String(req.params.id));
  res.status(result.ok ? 200 : 409).json(result);
});

app.post('/api/admin/faults', (req, res) => {
  const { handler, enabled } = req.body ?? {};
  if (!bus.handlers().some((h) => h.name === handler)) return bad(res, ['Unknown handler']);
  bus.setFault(handler, Boolean(enabled));
  broadcast({ type: 'faults', faults: bus.faultsActive() });
  res.json({ faults: bus.faultsActive() });
});

app.post('/api/admin/replay', async (_req, res) => {
  await bus.settle();
  res.json(flow.replay());
});

app.post('/api/admin/scenarios/:id', async (req, res) => {
  const id = String(req.params.id);
  if (!SCENARIOS.some((s) => s.id === id)) return res.status(404).json({ error: 'Unknown scenario' });
  void runScenario(id, bus); // runs in the background; watch it on /api/stream
  res.status(202).json({ accepted: true });
});

app.post('/api/admin/reset', async (_req, res) => {
  await flow.reset();
  res.json({ ok: true });
});

const PORT = Number(process.env.PORT ?? 4000);
app.listen(PORT, () => console.log(`InsureFlow EDP backend on http://localhost:${PORT}  (live stream: /api/stream)`));
