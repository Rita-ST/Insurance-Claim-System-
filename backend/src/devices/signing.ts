import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * Signed device message format (used in both directions over MQTT):
 *
 *   <hmac-sha256 hex, 64 chars>.<json body>
 *
 * The HMAC is computed over the exact bytes of the JSON body with the device's
 * secret key, so nothing has to be re-serialised to check it (ESP32 and Node
 * would format floats differently). The body is:
 *
 *   {"v":1,"id":"CAR-PL-409","ts":1765050000,"n":"9f2c41d07ab3e655","e":"accident.detected","seq":3,"p":{...}}
 *
 *   id  device (or "INSUREFLOW" for messages from the backend)
 *   ts  Unix time in seconds (NTP on the ESP32): messages older than the window are rejected
 *   n   random nonce: a nonce seen before is a replay and is rejected
 *   e   event name, p its payload
 */

export interface DeviceMessage {
  v: number;
  id: string;
  ts: number;
  n: string;
  e: string;
  seq?: number;
  p: Record<string, any>;
}

export type RejectReason = 'malformed' | 'unknown_device' | 'bad_signature' | 'stale_timestamp' | 'replayed_nonce' | 'event_not_allowed';

export function hmacHex(key: string, body: string): string {
  return createHmac('sha256', key).update(body, 'utf8').digest('hex');
}

export function sign(key: string, msg: Omit<DeviceMessage, 'ts' | 'n' | 'v'> & Partial<DeviceMessage>, now = Date.now()): string {
  const body = JSON.stringify({
    v: 1,
    ts: Math.floor(now / 1000),
    n: randomBytes(8).toString('hex'),
    ...msg,
  });
  return `${hmacHex(key, body)}.${body}`;
}

export function splitSigned(raw: string): { sig: string; body: string } | null {
  const dot = raw.indexOf('.');
  if (dot !== 64) return null;
  const sig = raw.slice(0, 64);
  if (!/^[0-9a-f]{64}$/i.test(sig)) return null;
  return { sig: sig.toLowerCase(), body: raw.slice(65) };
}

export function signatureValid(key: string, body: string, sig: string): boolean {
  const expected = Buffer.from(hmacHex(key, body), 'hex');
  const given = Buffer.from(sig, 'hex');
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** Remembers recent nonces per sender so a captured message cannot be sent again. */
export class NonceCache {
  private seen = new Map<string, Map<string, number>>();
  constructor(private readonly ttlMs: number) {}

  /** Returns false if this nonce was already used by this sender. */
  use(sender: string, nonce: string, now = Date.now()): boolean {
    let m = this.seen.get(sender);
    if (!m) this.seen.set(sender, (m = new Map()));
    for (const [n, t] of m) if (now - t > this.ttlMs) m.delete(n);
    if (m.has(nonce)) return false;
    m.set(nonce, now);
    return true;
  }
}

export interface VerifyOptions {
  keyFor: (deviceId: string) => string | undefined;
  allowed: (deviceId: string, event: string) => boolean;
  nonces: NonceCache;
  maxSkewSec: number;
  now?: number;
}

export type VerifyResult =
  | { ok: true; msg: DeviceMessage }
  | { ok: false; reason: RejectReason; deviceId?: string; detail: string };

export function verify(raw: string, o: VerifyOptions): VerifyResult {
  const parts = splitSigned(raw.trim());
  if (!parts) return { ok: false, reason: 'malformed', detail: 'Expected "<64 hex signature>.<json>"' };

  let msg: DeviceMessage;
  try {
    msg = JSON.parse(parts.body);
  } catch {
    return { ok: false, reason: 'malformed', detail: 'Body is not valid JSON' };
  }
  if (typeof msg?.id !== 'string' || typeof msg.e !== 'string' || typeof msg.ts !== 'number' || typeof msg.n !== 'string') {
    return { ok: false, reason: 'malformed', detail: 'Missing id, e, ts or n' };
  }
  const deviceId = msg.id;
  const key = o.keyFor(deviceId);
  if (!key) return { ok: false, reason: 'unknown_device', deviceId, detail: `No key registered for ${deviceId}` };
  if (!signatureValid(key, parts.body, parts.sig)) {
    return { ok: false, reason: 'bad_signature', deviceId, detail: 'HMAC does not match: forged or modified message' };
  }
  const now = o.now ?? Date.now();
  const skew = Math.abs(now / 1000 - msg.ts);
  if (skew > o.maxSkewSec) {
    return { ok: false, reason: 'stale_timestamp', deviceId, detail: `Timestamp is ${Math.round(skew)} s off (limit ${o.maxSkewSec} s)` };
  }
  if (!o.nonces.use(deviceId, msg.n, now)) {
    return { ok: false, reason: 'replayed_nonce', deviceId, detail: `Nonce ${msg.n} was already used: replayed message` };
  }
  if (!o.allowed(deviceId, msg.e)) {
    return { ok: false, reason: 'event_not_allowed', deviceId, detail: `${deviceId} may not send ${msg.e}` };
  }
  return { ok: true, msg: { ...msg, p: msg.p ?? {} } };
}
