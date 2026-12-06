import { describe, it, expect } from 'vitest';
import { EventBus } from '../src/events/eventBus';
import { createInsureFlow } from '../src/insureflow';
import { checkTelemetry, haversineKm } from '../src/security/fraudDetector';
import type { DomainEvent } from '../src/events/types';

const fast = () => createInsureFlow({ baseDelayMs: 0 });

describe('EventBus', () => {
  it('dispatches events in FIFO order', async () => {
    const bus = new EventBus({ baseDelayMs: 0 });
    const order: string[] = [];
    bus.subscribe('claim_submitted', 'recorder', ({ event }) => void order.push(event.payload.claimId));
    bus.publish('claim_submitted', { claimId: 'CLM-1' });
    bus.publish('claim_submitted', { claimId: 'CLM-2' });
    await bus.settle();
    expect(order).toEqual(['CLM-1', 'CLM-2']);
  });

  it('propagates correlationId and sets causationId on follow-up events', async () => {
    const bus = new EventBus({ baseDelayMs: 0 });
    bus.subscribe('claim_submitted', 'verifier', ({ emit, event }) => void emit('policy_verified', { claimId: event.payload.claimId }));
    const root = bus.publish('claim_submitted', { claimId: 'CLM-1' }, { source: 'customer' });
    await bus.settle();
    const child = bus.log.find((e) => e.name === 'policy_verified')!;
    expect(child.correlationId).toBe(root.correlationId);
    expect(child.causationId).toBe(root.id);
    expect(child.emittedBy).toBe('verifier');
  });

  it('retries a failing handler and succeeds without dead-lettering', async () => {
    const bus = new EventBus({ baseDelayMs: 0, maxAttempts: 3 });
    let calls = 0;
    bus.subscribe('claim_submitted', 'flaky', () => {
      calls++;
      if (calls < 3) throw new Error('temporary');
    });
    const evt = bus.publish('claim_submitted', { claimId: 'CLM-1' });
    await bus.settle();
    expect(calls).toBe(3);
    expect(evt.status).toBe('processed');
    expect(bus.deadLetters).toHaveLength(0);
  });

  it('sends a permanently failing delivery to the DLQ without blocking other handlers', async () => {
    const bus = new EventBus({ baseDelayMs: 0, maxAttempts: 2 });
    const seen: string[] = [];
    bus.subscribe('claim_submitted', 'broken', () => {
      throw new Error('SMTP down');
    });
    bus.subscribe('claim_submitted', 'healthy', () => void seen.push('ok'));
    const evt = bus.publish('claim_submitted', { claimId: 'CLM-1' });
    await bus.settle();
    expect(seen).toEqual(['ok']);
    expect(evt.status).toBe('dead_lettered');
    expect(bus.deadLetters).toHaveLength(1);
    expect(bus.deadLetters[0]).toMatchObject({ handler: 'broken', error: 'SMTP down', attempts: 2 });
    expect(bus.log.some((e) => e.name === 'system.dead_lettered')).toBe(true);
  });

  it('recovers a dead letter once the fault is fixed', async () => {
    const bus = new EventBus({ baseDelayMs: 0, maxAttempts: 1 });
    bus.subscribe('customer_notified', 'email-gateway', () => {});
    bus.setFault('email-gateway', true);
    const evt = bus.publish('customer_notified', { claimId: 'CLM-1' });
    await bus.settle();
    expect(bus.deadLetters).toHaveLength(1);

    bus.setFault('email-gateway', false);
    const result = await bus.retryDeadLetter(bus.deadLetters[0]!.id);
    await bus.settle();
    expect(result.ok).toBe(true);
    expect(bus.deadLetters).toHaveLength(0);
    expect(evt.status).toBe('processed');
    expect(bus.log.some((e) => e.name === 'system.dead_letter_recovered')).toBe(true);
  });
});

describe('InsureFlow pipeline', () => {
  const submit = (flow: ReturnType<typeof fast>, data: Record<string, any> = {}) =>
    flow.bus.publish(
      'claim_submitted',
      {
        claimId: `CLM-${Math.random().toString(36).slice(2, 8)}`,
        channel: 'web',
        customerName: 'Anna',
        customerEmail: 'anna@example.com',
        policyNumber: 'POL-8841',
        vehicleReg: 'WA 1',
        accidentDate: new Date().toISOString().slice(0, 10),
        description: 'Rear-ended at a red light, bumper damaged.',
        estimatedAmount: 12500,
        ...data,
      },
      { source: 'customer' },
    );

  it('verifies a valid policy and notifies the customer', async () => {
    const flow = fast();
    const e = submit(flow);
    await flow.bus.settle();
    const claim = flow.model.claims.get(e.payload.claimId)!;
    expect(claim.status).toBe('Under Review');
    expect(flow.model.notifications[0]?.message).toContain('Under Review');
    const chain = flow.bus.log.filter((x) => x.correlationId === e.correlationId).map((x) => x.name);
    expect(chain).toEqual(['claim_submitted', 'policy_verified', 'customer_notified']);
  });

  it('rejects an invalid policy number', async () => {
    const flow = fast();
    const e = submit(flow, { policyNumber: 'INVALID-99' });
    await flow.bus.settle();
    expect(flow.model.claims.get(e.payload.claimId)!.status).toBe('Rejected');
  });

  it('flags a fraud ring (velocity, duplicate vehicle, copy-paste description)', async () => {
    const flow = fast();
    const story = 'Hit by an unknown driver who fled the scene, front wing destroyed.';
    submit(flow, { policyNumber: 'POL-7777', vehicleReg: 'GD 1', description: story });
    submit(flow, { policyNumber: 'POL-7777', vehicleReg: 'GD 2', description: 'Scratched while parking at the mall.' });
    const third = submit(flow, { policyNumber: 'POL-7777', vehicleReg: 'GD 3', description: 'Mirror broken by a cyclist on Długa.' });
    const other = submit(flow, { policyNumber: 'POL-3141', vehicleReg: 'GD 1', description: story });
    await flow.bus.settle();

    const rules = flow.model.alerts.map((a) => a.ruleId).sort();
    expect(rules).toEqual(['COPY_PASTE_DESCRIPTION', 'CLAIM_VELOCITY', 'DUPLICATE_CLAIM'].sort());
    expect(flow.model.claims.get(third.payload.claimId)!.status).toBe('Flagged');
    const ewa = flow.model.claims.get(other.payload.claimId)!;
    expect(ewa.status).toBe('Flagged');
    expect(ewa.riskScore).toBe(70);
  });

  it('turns an ESP32 crash into an emergency dispatch and an automatic claim', async () => {
    const flow = fast();
    flow.bus.publish('accident.detected', { vehicleId: 'CAR-PL-409', seq: 1, trigger: 'manual_sos_button', impactSeverity: 60, lat: 52.2297, lng: 21.0122 }, { source: 'device' });
    await flow.bus.settle();
    expect(flow.model.dispatches).toHaveLength(1);
    const claim = [...flow.model.claims.values()][0]!;
    expect(claim.channel).toBe('telematics');
    expect(claim.status).toBe('Under Review');
    expect(flow.model.dispatches[0]!.claimId).toBe(claim.id);
  });

  it('keeps processing claims while the email gateway is down (DLQ)', async () => {
    const flow = createInsureFlow({ baseDelayMs: 0, maxAttempts: 2 });
    flow.bus.setFault('email-gateway', true);
    const e = submit(flow);
    await flow.bus.settle();
    expect(flow.model.claims.get(e.payload.claimId)!.status).toBe('Under Review');
    expect(flow.bus.deadLetters.map((d) => d.handler)).toEqual(['email-gateway']);
  });

  it('rebuilds exactly the same state by replaying the event log', async () => {
    const flow = fast();
    submit(flow);
    submit(flow, { estimatedAmount: 55000 });
    submit(flow, { policyNumber: 'BAD' });
    await flow.bus.settle();
    const result = flow.replay();
    expect(result.consistent).toBe(true);
    expect(result.claims).toBe(3);
  });
});

describe('Telemetry threat rules', () => {
  const ev = (seq: number, sec: number, lat: number, lng: number, s: number): DomainEvent => ({
    id: `EVT-${seq}`,
    seq,
    name: 'accident.detected',
    timestamp: new Date(Date.UTC(2026, 0, 1, 12, 0, sec)).toISOString(),
    correlationId: 'C',
    causationId: null,
    source: 'device',
    status: 'processed',
    deliveries: [],
    payload: { vehicleId: 'CAR-1', seq: s, lat, lng },
  });

  it('computes Warsaw → Berlin as about 520 km', () => {
    expect(haversineKm(52.2297, 21.0122, 52.52, 13.405)).toBeGreaterThan(510);
    expect(haversineKm(52.2297, 21.0122, 52.52, 13.405)).toBeLessThan(530);
  });

  it('detects impossible travel and replayed sequence numbers', () => {
    const a = ev(1, 0, 52.2297, 21.0122, 10);
    const b = ev(2, 4, 52.52, 13.405, 9);
    const rules = checkTelemetry(b, [a, b]).map((f) => f.ruleId);
    expect(rules).toContain('IMPOSSIBLE_TRAVEL');
    expect(rules).toContain('TELEMETRY_REPLAY');
  });

  it('does not alert on a normal second crash report from the same place', () => {
    const a = ev(1, 0, 52.2297, 21.0122, 10);
    const b = ev(2, 30, 52.2298, 21.0123, 11);
    expect(checkTelemetry(b, [a, b])).toEqual([]);
  });
});
