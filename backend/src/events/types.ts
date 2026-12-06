// ─── Event catalog ──────────────────────────────────────────────────────────
// Every state change in InsureFlow is an immutable event. See ../../../events.md

export const EVENT_NAMES = [
  // Claim lifecycle
  'claim_submitted',
  'policy_verified',
  'policy_verification_failed',
  'document_uploaded',
  'claim_flagged',
  'adjuster_assigned',
  'claim_approved',
  'claim_rejected',
  'payment_processed',
  'customer_notified',
  // IoT / hardware (ESP32)
  'accident.detected',
  'driving.harsh_braking',
  'emergency.dispatched',
  'kiosk.request.created',
  'device.online',
  'device.offline',
  'device.message_rejected',
  // Security
  'fraud.suspected',
  // Platform / reliability
  'system.dead_lettered',
  'system.dead_letter_recovered',
] as const;

export type EventName = (typeof EVENT_NAMES)[number];

export type EventSource = 'customer' | 'staff' | 'device' | 'handler' | 'system';

export type EventStatus = 'queued' | 'processing' | 'processed' | 'dead_lettered';

export interface Delivery {
  handler: string;
  status: 'pending' | 'processed' | 'failed' | 'recovered';
  attempts: number;
  error?: string;
}

/** The envelope every event travels in. */
export interface DomainEvent<P = Record<string, any>> {
  id: string;
  seq: number;
  name: EventName;
  timestamp: string;
  /** Shared by every event in one business flow (e.g. one claim). */
  correlationId: string;
  /** The event that directly caused this one (null for commands from outside). */
  causationId: string | null;
  source: EventSource;
  /** Which handler emitted it (only when source === 'handler'). */
  emittedBy?: string;
  status: EventStatus;
  deliveries: Delivery[];
  payload: P;
}

export interface DeadLetter {
  id: string;
  eventId: string;
  eventName: EventName;
  correlationId: string;
  handler: string;
  error: string;
  attempts: number;
  failedAt: string;
}

export type ClaimStatus = 'Submitted' | 'Under Review' | 'Flagged' | 'Approved' | 'Rejected' | 'Paid';

export type Severity = 'low' | 'medium' | 'high' | 'critical';

export interface FraudSignal {
  eventId: string;
  ruleId: string;
  severity: Severity;
  score: number;
  reason: string;
  timestamp: string;
}

export interface ClaimRecord {
  id: string;
  correlationId: string;
  channel: 'web' | 'telematics';
  customerName: string;
  customerEmail: string;
  policyNumber: string;
  vehicleReg: string;
  accidentDate: string;
  description: string;
  estimatedAmount: number;
  status: ClaimStatus;
  assignedAdjuster?: string;
  flagReasons: string[];
  rejectionReason?: string;
  riskScore: number;
  fraudSignals: FraudSignal[];
  documents: { name: string; uploadedAt: string }[];
  paymentReference?: string;
  location?: { lat: number; lng: number };
  createdAt: string;
  updatedAt: string;
}

export interface Notification {
  id: string;
  claimId: string;
  email: string;
  message: string;
  timestamp: string;
}

export interface SecurityAlert {
  id: string;
  eventId: string;
  correlationId: string;
  ruleId: string;
  severity: Severity;
  score: number;
  reason: string;
  claimId?: string;
  vehicleId?: string;
  timestamp: string;
}

export interface VehicleStats {
  vehicleId: string;
  crashes: number;
  harshBraking: number;
  lastEventAt: string;
}

export interface Dispatch {
  eventId: string;
  claimId: string;
  vehicleId: string;
  lat: number;
  lng: number;
  etaMin: number;
  timestamp: string;
}
