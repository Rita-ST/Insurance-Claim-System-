import type { ClaimRecord, DomainEvent, Severity } from '../events/types';
import type { ReadModel } from '../projections/claimsProjection';

/**
 * Fraud & threat detection rules.
 * Each rule looks at one incoming event plus history (read-model or event log)
 * and returns findings. The detector handler turns findings into
 * `fraud.suspected` events, so security is just another event-driven consumer.
 */

export interface Finding {
  ruleId: string;
  severity: Severity;
  score: number;
  reason: string;
}

export interface RuleInfo {
  id: string;
  appliesTo: 'claim_submitted' | 'accident.detected' | 'device message' | 'heartbeat';
  severity: Severity;
  description: string;
}

export const RULES: RuleInfo[] = [
  { id: 'CLAIM_VELOCITY', appliesTo: 'claim_submitted', severity: 'high', description: '3 or more claims on the same policy within 30 days' },
  { id: 'DUPLICATE_CLAIM', appliesTo: 'claim_submitted', severity: 'high', description: 'Same vehicle and accident date as an existing claim' },
  { id: 'COPY_PASTE_DESCRIPTION', appliesTo: 'claim_submitted', severity: 'medium', description: 'Identical accident description used on a different policy (possible fraud ring)' },
  { id: 'FUTURE_ACCIDENT_DATE', appliesTo: 'claim_submitted', severity: 'high', description: 'Accident date is in the future' },
  { id: 'LATE_REPORTING', appliesTo: 'claim_submitted', severity: 'low', description: 'Accident reported more than 90 days after it happened' },
  { id: 'IMPOSSIBLE_TRAVEL', appliesTo: 'accident.detected', severity: 'critical', description: 'Vehicle GPS moved faster than 300 km/h between two crash reports (spoofed telemetry)' },
  { id: 'TELEMETRY_REPLAY', appliesTo: 'accident.detected', severity: 'high', description: 'Device sequence number went backwards within 2 minutes (replayed message)' },
  { id: 'FORGED_DEVICE_MESSAGE', appliesTo: 'device message', severity: 'critical', description: 'HMAC signature does not match: the message was forged or changed on the way' },
  { id: 'REPLAYED_DEVICE_MESSAGE', appliesTo: 'device message', severity: 'high', description: 'A captured message was sent again (nonce already used)' },
  { id: 'STALE_DEVICE_MESSAGE', appliesTo: 'device message', severity: 'medium', description: 'Message timestamp is more than 2 minutes off' },
  { id: 'UNKNOWN_DEVICE', appliesTo: 'device message', severity: 'high', description: 'Message from a device ID that is not registered' },
  { id: 'UNAUTHORIZED_DEVICE_EVENT', appliesTo: 'device message', severity: 'high', description: 'A device sent an event it is not allowed to send' },
  { id: 'DEVICE_OFFLINE', appliesTo: 'heartbeat', severity: 'medium', description: 'Telematics box stopped sending heartbeats for 45 seconds (unplugged or tampered with)' },
  { id: 'DEVICE_FLOOD', appliesTo: 'accident.detected', severity: 'medium', description: '5 or more crash reports from one vehicle within 60 seconds' },
];

const DAY = 86_400_000;

function normalise(s: string): string {
  return s.trim().toLowerCase().replace(/\s+/g, ' ');
}

export function checkClaim(claim: ClaimRecord, model: ReadModel, now = Date.now()): Finding[] {
  if (claim.channel !== 'web') return []; // telematics claims are covered by device rules
  const findings: Finding[] = [];
  const others = [...model.claims.values()].filter((c) => c.id !== claim.id && c.channel === 'web');

  const recentSamePolicy = others.filter(
    (c) =>
      c.policyNumber.toUpperCase() === claim.policyNumber.toUpperCase() &&
      Date.parse(claim.createdAt) - Date.parse(c.createdAt) <= 30 * DAY,
  );
  if (recentSamePolicy.length >= 2) {
    findings.push({
      ruleId: 'CLAIM_VELOCITY',
      severity: 'high',
      score: 40,
      reason: `${recentSamePolicy.length + 1} claims on policy ${claim.policyNumber} within 30 days`,
    });
  }

  if (claim.vehicleReg) {
    const dup = others.find(
      (c) => normalise(c.vehicleReg) === normalise(claim.vehicleReg) && c.accidentDate === claim.accidentDate,
    );
    if (dup) {
      findings.push({
        ruleId: 'DUPLICATE_CLAIM',
        severity: 'high',
        score: 45,
        reason: `Vehicle ${claim.vehicleReg} already claimed for ${claim.accidentDate} in ${dup.id}`,
      });
    }
  }

  if (claim.description.trim().length >= 20) {
    const copy = others.find(
      (c) => normalise(c.description) === normalise(claim.description) && c.policyNumber !== claim.policyNumber,
    );
    if (copy) {
      findings.push({
        ruleId: 'COPY_PASTE_DESCRIPTION',
        severity: 'medium',
        score: 25,
        reason: `Description is identical to ${copy.id} on another policy (${copy.policyNumber})`,
      });
    }
  }

  const accident = Date.parse(claim.accidentDate);
  if (!Number.isNaN(accident)) {
    if (accident > now + DAY) {
      findings.push({ ruleId: 'FUTURE_ACCIDENT_DATE', severity: 'high', score: 35, reason: `Accident date ${claim.accidentDate} is in the future` });
    } else if (now - accident > 90 * DAY) {
      findings.push({
        ruleId: 'LATE_REPORTING',
        severity: 'low',
        score: 10,
        reason: `Reported ${Math.floor((now - accident) / DAY)} days after the accident`,
      });
    }
  }

  return findings;
}

/** Great-circle distance in km. */
export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

export function checkTelemetry(event: DomainEvent, log: DomainEvent[]): Finding[] {
  const p = event.payload;
  const t = Date.parse(event.timestamp);
  const history = log.filter(
    (e) => e.name === 'accident.detected' && e.id !== event.id && e.seq < event.seq && e.payload.vehicleId === p.vehicleId,
  );
  const findings: Finding[] = [];
  const prev = history[history.length - 1];

  if (prev) {
    const hours = Math.max((t - Date.parse(prev.timestamp)) / 3_600_000, 1 / 3600);
    const km = haversineKm(prev.payload.lat, prev.payload.lng, p.lat, p.lng);
    const speed = km / hours;
    if (km > 1 && speed > 300) {
      findings.push({
        ruleId: 'IMPOSSIBLE_TRAVEL',
        severity: 'critical',
        score: 60,
        reason: `${p.vehicleId} "moved" ${km.toFixed(0)} km in ${(hours * 60).toFixed(1)} min (${speed.toFixed(0)} km/h)`,
      });
    }
    if (Number(p.seq) <= Number(prev.payload.seq) && t - Date.parse(prev.timestamp) < 120_000) {
      findings.push({
        ruleId: 'TELEMETRY_REPLAY',
        severity: 'high',
        score: 40,
        reason: `${p.vehicleId} sent seq ${p.seq} after seq ${prev.payload.seq} (replayed or forged message)`,
      });
    }
  }

  const lastMinute = history.filter((e) => t - Date.parse(e.timestamp) <= 60_000).length + 1;
  if (lastMinute >= 5) {
    findings.push({
      ruleId: 'DEVICE_FLOOD',
      severity: 'medium',
      score: 20,
      reason: `${lastMinute} crash reports from ${p.vehicleId} in 60 s`,
    });
  }
  return findings;
}
