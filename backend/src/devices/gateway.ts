import type { EventBus } from '../events/eventBus';
import type { EventName } from '../events/types';
import { DEVICES, deviceById, displayFor, topics } from './registry';
import { NonceCache, sign, verify, type RejectReason } from './signing';

/**
 * Device gateway: the only door between MQTT and the event bus.
 *
 * Inbound (car → InsureFlow): every message must be signed with the device's
 * key, fresh (timestamp within ±MAX_SKEW s) and never seen before (nonce).
 * Valid messages become domain events; invalid ones become
 * `device.message_rejected` security events instead.
 *
 * Heartbeats only update the device status (they would flood the event log);
 * the transitions are events: `device.online` and `device.offline`.
 *
 * Outbound (InsureFlow → driver display): messages are signed with the
 * display's key, so nobody on the broker can fake "help is on the way".
 */

export const MAX_SKEW_SEC = 120;
export const OFFLINE_AFTER_MS = 45_000;
const REJECT_EVENT_COOLDOWN_MS = 10_000;

export interface DeviceStatus {
  id: string;
  kind: string;
  title: string;
  online: boolean;
  lastSeen: string | null;
  rssi: number | null;
  uptimeS: number | null;
  accepted: number;
  rejected: number;
  lastRejection: string | null;
  displayMessages: number;
}

export type Publish = (topic: string, payload: string) => Promise<void>;

export class DeviceGateway {
  private nonces = new NonceCache(10 * 60_000);
  private status = new Map<string, DeviceStatus>();
  private lastRejectEvent = new Map<string, number>();
  private publishFn: Publish | null = null;

  constructor(private readonly bus: EventBus, private readonly clock: () => number = Date.now) {
    for (const d of DEVICES) {
      this.status.set(d.id, {
        id: d.id,
        kind: d.kind,
        title: d.title,
        online: false,
        lastSeen: null,
        rssi: null,
        uptimeS: null,
        accepted: 0,
        rejected: 0,
        lastRejection: null,
        displayMessages: 0,
      });
    }
  }

  /** Connect the outbound side (an MQTT client, or a fake in tests). */
  setPublisher(fn: Publish | null): void {
    this.publishFn = fn;
  }

  devices(): DeviceStatus[] {
    return [...this.status.values()];
  }

  /** Handle one raw MQTT message from a car topic. */
  handle(raw: string): { ok: boolean; reason?: RejectReason } {
    const now = this.clock();
    const result = verify(raw, {
      keyFor: (id) => deviceById(id)?.key,
      allowed: (id, e) => deviceById(id)?.sends.includes(e) ?? false,
      nonces: this.nonces,
      maxSkewSec: MAX_SKEW_SEC,
      now,
    });

    if (!result.ok) {
      const st = result.deviceId ? this.status.get(result.deviceId) : undefined;
      if (st) {
        st.rejected++;
        st.lastRejection = `${result.reason}: ${result.detail}`;
      }
      const key = `${result.deviceId ?? '?'}|${result.reason}`;
      if (now - (this.lastRejectEvent.get(key) ?? 0) > REJECT_EVENT_COOLDOWN_MS) {
        this.lastRejectEvent.set(key, now);
        this.bus.publish(
          'device.message_rejected',
          { deviceId: result.deviceId ?? 'unknown', reason: result.reason, detail: result.detail, sample: raw.slice(0, 160) },
          { source: 'system' },
        );
      }
      return { ok: false, reason: result.reason };
    }

    const { msg } = result;
    const st = this.status.get(msg.id)!;
    const wasOnline = st.online;
    st.online = true;
    st.lastSeen = new Date(now).toISOString();
    st.accepted++;

    if (!wasOnline) this.bus.publish('device.online', { deviceId: msg.id }, { source: 'device' });

    if (msg.e === 'device.heartbeat') {
      st.rssi = typeof msg.p.rssi === 'number' ? msg.p.rssi : st.rssi;
      st.uptimeS = typeof msg.p.uptimeS === 'number' ? msg.p.uptimeS : st.uptimeS;
      return { ok: true };
    }

    this.bus.publish(
      msg.e as EventName,
      { ...msg.p, vehicleId: msg.id, seq: Number(msg.seq ?? msg.p.seq ?? 0), signed: true, nonce: msg.n },
      { source: 'device' },
    );
    return { ok: true };
  }

  /** Call periodically: devices that stopped sending heartbeats go offline. */
  tick(): void {
    const now = this.clock();
    for (const st of this.status.values()) {
      if (st.kind !== 'telematics' || !st.online || !st.lastSeen) continue;
      const silentMs = now - Date.parse(st.lastSeen);
      if (silentMs > OFFLINE_AFTER_MS) {
        st.online = false;
        this.bus.publish(
          'device.offline',
          { deviceId: st.id, silentForS: Math.round(silentMs / 1000), lastSeen: st.lastSeen },
          { source: 'system' },
        );
      }
    }
  }

  /**
   * Send a signed message to the driver display of a car.
   * Returns false when MQTT is switched off; throws when it is on but the
   * message cannot be delivered (so the bus retries it, then dead-letters it).
   */
  async sendToDisplay(carId: string, event: string, payload: Record<string, any>): Promise<boolean> {
    const display = displayFor(carId);
    if (!display || !this.publishFn) return false;
    await this.publishFn(topics.display(carId), sign(display.key, { id: 'INSUREFLOW', e: event, p: payload }, this.clock()));
    this.status.get(display.id)!.displayMessages++;
    return true;
  }
}
