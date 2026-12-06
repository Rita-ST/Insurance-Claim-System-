import type {
  ClaimRecord,
  Dispatch,
  DomainEvent,
  Notification,
  SecurityAlert,
} from '../events/types';

/**
 * Read-model built only from events (event sourcing).
 * `applyEvent` is a pure-ish reducer: given the same log, it always rebuilds the
 * same state. That is what makes "replay" possible.
 */
export interface ReadModel {
  claims: Map<string, ClaimRecord>;
  notifications: Notification[];
  alerts: SecurityAlert[];
  dispatches: Dispatch[];
}

export const emptyReadModel = (): ReadModel => ({
  claims: new Map(),
  notifications: [],
  alerts: [],
  dispatches: [],
});

const TERMINAL = new Set(['Rejected', 'Paid']);

export function applyEvent(model: ReadModel, event: DomainEvent): void {
  const p = event.payload;
  const claim = p.claimId ? model.claims.get(p.claimId) : undefined;
  const touch = (c: ClaimRecord) => (c.updatedAt = event.timestamp);

  switch (event.name) {
    case 'claim_submitted': {
      model.claims.set(p.claimId, {
        id: p.claimId,
        correlationId: event.correlationId,
        channel: p.channel ?? 'web',
        customerName: p.customerName,
        customerEmail: p.customerEmail ?? '',
        policyNumber: p.policyNumber,
        vehicleReg: p.vehicleReg ?? '',
        accidentDate: p.accidentDate ?? event.timestamp.slice(0, 10),
        description: p.description ?? '',
        estimatedAmount: Number(p.estimatedAmount) || 0,
        status: 'Submitted',
        flagReasons: [],
        riskScore: 0,
        fraudSignals: [],
        documents: [],
        ...(p.location ? { location: p.location } : {}),
        createdAt: event.timestamp,
        updatedAt: event.timestamp,
      });
      break;
    }
    case 'policy_verified':
      if (claim && claim.status === 'Submitted') {
        claim.status = 'Under Review';
        touch(claim);
      }
      break;
    case 'policy_verification_failed':
      if (claim) {
        claim.status = 'Rejected';
        claim.rejectionReason = p.reason;
        touch(claim);
      }
      break;
    case 'claim_flagged':
      if (claim && !TERMINAL.has(claim.status)) {
        claim.status = 'Flagged';
        if (!claim.flagReasons.includes(p.reason)) claim.flagReasons.push(p.reason);
        touch(claim);
      }
      break;
    case 'document_uploaded':
      if (claim) {
        claim.documents.push({ name: p.fileName, uploadedAt: event.timestamp });
        touch(claim);
      }
      break;
    case 'adjuster_assigned':
      if (claim) {
        claim.assignedAdjuster = p.adjusterName;
        touch(claim);
      }
      break;
    case 'claim_approved':
      if (claim) {
        claim.status = 'Approved';
        touch(claim);
      }
      break;
    case 'claim_rejected':
      if (claim) {
        claim.status = 'Rejected';
        if (p.reason) claim.rejectionReason = p.reason;
        touch(claim);
      }
      break;
    case 'payment_processed':
      if (claim) {
        claim.status = 'Paid';
        claim.paymentReference = p.reference;
        touch(claim);
      }
      break;
    case 'customer_notified':
      model.notifications.unshift({
        id: event.id,
        claimId: p.claimId,
        email: p.email,
        message: p.message,
        timestamp: event.timestamp,
      });
      break;
    case 'fraud.suspected': {
      model.alerts.unshift({
        id: event.id,
        eventId: p.triggerEventId ?? event.causationId ?? event.id,
        correlationId: event.correlationId,
        ruleId: p.ruleId,
        severity: p.severity,
        score: p.score,
        reason: p.reason,
        ...(p.claimId ? { claimId: p.claimId } : {}),
        ...(p.vehicleId ? { vehicleId: p.vehicleId } : {}),
        timestamp: event.timestamp,
      });
      if (claim) {
        claim.fraudSignals.push({
          eventId: event.id,
          ruleId: p.ruleId,
          severity: p.severity,
          score: p.score,
          reason: p.reason,
          timestamp: event.timestamp,
        });
        claim.riskScore = Math.min(100, claim.riskScore + Number(p.score || 0));
        touch(claim);
      }
      break;
    }
    case 'emergency.dispatched':
      model.dispatches.unshift({
        eventId: event.id,
        claimId: p.claimId,
        vehicleId: p.vehicleId,
        lat: p.lat,
        lng: p.lng,
        etaMin: p.etaMin,
        timestamp: event.timestamp,
      });
      break;
    default:
      break;
  }
}

export function rebuild(log: DomainEvent[]): ReadModel {
  const model = emptyReadModel();
  for (const e of [...log].sort((a, b) => a.seq - b.seq)) applyEvent(model, e);
  return model;
}

/** Stable fingerprint of the state, used to prove replay gives the same result. */
export function fingerprint(model: ReadModel): string {
  const claims = [...model.claims.values()]
    .map((c) => `${c.id}:${c.status}:${c.riskScore}:${c.documents.length}:${c.assignedAdjuster ?? ''}`)
    .sort()
    .join('|');
  return `${claims}#${model.notifications.length}#${model.alerts.length}#${model.dispatches.length}`;
}
