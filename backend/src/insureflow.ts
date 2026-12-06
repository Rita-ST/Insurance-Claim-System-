import fs from 'node:fs';
import { EventBus, type BusNotification } from './events/eventBus';
import type { DeadLetter, DomainEvent } from './events/types';
import { applyEvent, emptyReadModel, fingerprint, rebuild, type ReadModel } from './projections/claimsProjection';
import { checkClaim, checkTelemetry, type Finding } from './security/fraudDetector';
import { DeviceGateway } from './devices/gateway';

export interface InsureFlowOptions {
  /** JSON file for the event log + DLQ. Omit to keep everything in memory (tests). */
  dataFile?: string;
  baseDelayMs?: number;
  maxAttempts?: number;
  onChange?: (n: BusNotification) => void;
}

export const TELEMATICS_POLICIES: Record<string, string> = { 'CAR-PL-409': 'POL-8841' };

/**
 * Builds the whole system: event bus + read-model + all handlers.
 * The read-model is never written directly; it only changes when an event is applied.
 */
export function createInsureFlow(opts: InsureFlowOptions = {}) {
  let model: ReadModel = emptyReadModel();
  let saveTimer: NodeJS.Timeout | null = null;

  const persist = () => {
    if (!opts.dataFile || saveTimer) return;
    saveTimer = setTimeout(() => {
      saveTimer = null;
      fs.writeFileSync(opts.dataFile!, JSON.stringify({ eventLog: bus.log, deadLetters: bus.deadLetters }, null, 2));
    }, 100);
  };

  const bus: EventBus = new EventBus({
    maxAttempts: opts.maxAttempts ?? 3,
    baseDelayMs: opts.baseDelayMs ?? 150,
    project: (event) => applyEvent(model, event),
    onChange: (n) => {
      persist();
      opts.onChange?.(n);
    },
  });

  // ─── 1. Policy verification ───────────────────────────────────────────────
  bus.subscribe('claim_submitted', 'policy-verifier', ({ event, emit }) => {
    const { claimId, policyNumber } = event.payload;
    if (/^POL-\d{4,}$/i.test(policyNumber ?? '')) emit('policy_verified', { claimId, policyNumber });
    else emit('policy_verification_failed', { claimId, reason: 'Policy format invalid (expected POL-XXXX)' });
  });

  // ─── 2. Business risk screening ───────────────────────────────────────────
  bus.subscribe('claim_submitted', 'risk-screener', ({ event, emit }) => {
    const { claimId, estimatedAmount, description = '', channel } = event.payload;
    if (channel === 'telematics') return;
    if (estimatedAmount > 40000) emit('claim_flagged', { claimId, reason: 'High claim value (> 40 000 zł)' });
    else if (description.trim().length < 15) emit('claim_flagged', { claimId, reason: 'Incomplete accident description' });
  });

  // ─── 3. Telematics: ESP32 crash → emergency dispatch + automatic claim ────
  bus.subscribe('accident.detected', 'telematics-claim-opener', ({ event, emit }) => {
    const p = event.payload;
    const claimId = `CLM-${event.id.slice(4, 10)}`;
    emit('claim_submitted', {
      claimId,
      channel: 'telematics',
      customerName: `Telematics auto-claim (${p.vehicleId})`,
      customerEmail: 'telematics@insureflow.local',
      policyNumber: p.policyNumber ?? TELEMATICS_POLICIES[p.vehicleId] ?? 'POL-8841',
      vehicleReg: p.vehicleId,
      accidentDate: event.timestamp.slice(0, 10),
      description: `Automatic crash detection (${p.trigger}, ${p.impactSeverity}% G-force) at GPS ${p.lat}, ${p.lng}.`,
      estimatedAmount: Math.max(15000, Number(p.impactSeverity) * 600),
      location: { lat: p.lat, lng: p.lng },
    });
    emit('emergency.dispatched', {
      claimId,
      vehicleId: p.vehicleId,
      policeNotified: true,
      lat: p.lat,
      lng: p.lng,
      etaMin: 6,
    });
  });

  // ─── 4. Fraud & threat detection (security consumer) ──────────────────────
  const raise = (emit: (n: any, p: any) => DomainEvent, trigger: DomainEvent, f: Finding, extra: Record<string, any>) =>
    emit('fraud.suspected', { ...f, ...extra, triggerEventId: trigger.id, triggerEvent: trigger.name });

  bus.subscribe('claim_submitted', 'fraud-detector', ({ event, emit }) => {
    const claim = model.claims.get(event.payload.claimId);
    if (!claim) return;
    for (const f of checkClaim(claim, model)) raise(emit, event, f, { claimId: claim.id });
  });

  bus.subscribe('accident.detected', 'fraud-detector', ({ event, emit }) => {
    const claimId = `CLM-${event.id.slice(4, 10)}`;
    for (const f of checkTelemetry(event, bus.log)) raise(emit, event, f, { claimId, vehicleId: event.payload.vehicleId });
  });

  // ─── 5. Escalation: serious fraud signals put the claim on hold ───────────
  bus.subscribe('fraud.suspected', 'risk-escalation', ({ event, emit }) => {
    const { claimId, severity, ruleId } = event.payload;
    if (claimId && model.claims.has(claimId) && (severity === 'high' || severity === 'critical')) {
      emit('claim_flagged', { claimId, reason: `Security: ${ruleId}` });
    }
  });

  // ─── 6. Customer notifications ────────────────────────────────────────────
  const notify = (claimId: string, message: (c: any) => string) => {
    const c = model.claims.get(claimId);
    return c && c.channel === 'web' ? { claimId, email: c.customerEmail, message: message(c) } : null;
  };
  const messages: [Parameters<typeof bus.subscribe>[0], (e: DomainEvent, c: any) => string][] = [
    ['policy_verified', (_e, c) => `Policy ${c.policyNumber} verified. Your claim ${c.id} is now Under Review.`],
    ['policy_verification_failed', (e) => `Claim rejected: ${e.payload.reason}`],
    ['adjuster_assigned', (e) => `Adjuster ${e.payload.adjusterName} has been assigned to your claim.`],
    ['claim_approved', (_e, c) => `Your claim for ${c.estimatedAmount.toLocaleString('pl-PL')} zł has been approved for payout.`],
    ['claim_rejected', (e, c) => `Your claim ${c.id} was rejected after review${e.payload.reason ? `: ${e.payload.reason}` : '.'}`],
    ['payment_processed', (e) => `Payment ${e.payload.reference} of ${Number(e.payload.amount).toLocaleString('pl-PL')} zł has been sent.`],
  ];
  for (const [name, msg] of messages) {
    bus.subscribe(name, 'customer-notifier', ({ event, emit }) => {
      const n = notify(event.payload.claimId, (c) => msg(event, c));
      if (n) emit('customer_notified', n);
    });
  }

  // ─── 7. Email gateway (external service — the chaos-engineering target) ───
  bus.subscribe('customer_notified', 'email-gateway', () => {
    // A real system would call an SMTP / SMS provider here.
  });

  // ─── 8. Driver display: push signed updates to the car's ESP32 screen ──────
  const gateway = new DeviceGateway(bus);
  const telematicsClaim = (claimId: string) => {
    const c = model.claims.get(claimId);
    return c && c.channel === 'telematics' ? c : undefined;
  };
  bus.subscribe('emergency.dispatched', 'driver-display', async ({ event }) => {
    const p = event.payload;
    await gateway.sendToDisplay(p.vehicleId, 'emergency.dispatched', { claimId: p.claimId, etaMin: p.etaMin });
  });
  for (const name of ['policy_verified', 'claim_flagged', 'claim_approved', 'claim_rejected', 'payment_processed'] as const) {
    bus.subscribe(name, 'driver-display', async ({ event }) => {
      const c = telematicsClaim(event.payload.claimId);
      if (!c) return;
      await gateway.sendToDisplay(c.vehicleReg, 'claim.status', { claimId: c.id, status: c.status });
    });
  }

  // ─── restore persisted log ────────────────────────────────────────────────
  if (opts.dataFile && fs.existsSync(opts.dataFile)) {
    try {
      const raw = JSON.parse(fs.readFileSync(opts.dataFile, 'utf-8'));
      if (Array.isArray(raw.eventLog) && raw.eventLog.every((e: DomainEvent) => typeof e.seq === 'number')) {
        bus.restore(raw.eventLog as DomainEvent[], (raw.deadLetters ?? []) as DeadLetter[]);
        model = rebuild(bus.log);
      }
    } catch {
      /* corrupt or old-format file: start fresh */
    }
  }

  return {
    bus,
    gateway,
    get model() {
      return model;
    },
    /** Throw away the read-model and rebuild it from the event log. */
    replay() {
      const before = fingerprint(model);
      const started = performance.now();
      model = rebuild(bus.log);
      return {
        eventsReplayed: bus.log.length,
        claims: model.claims.size,
        durationMs: Number((performance.now() - started).toFixed(2)),
        consistent: before === fingerprint(model),
      };
    },
    async reset() {
      await bus.settle();
      bus.reset();
      model = emptyReadModel();
      persist();
    },
  };
}

export type InsureFlow = ReturnType<typeof createInsureFlow>;
