import { describe, it, expect, afterEach } from 'vitest';
import net from 'node:net';
import mqtt from 'mqtt';
import { Aedes } from 'aedes';
import { createInsureFlow } from '../src/insureflow';
import { hmacHex, sign, NonceCache, verify } from '../src/devices/signing';
import { DEVICES, topics } from '../src/devices/registry';
import { OFFLINE_AFTER_MS } from '../src/devices/gateway';
import { startMqttBridge } from '../src/devices/mqttBridge';

const car = DEVICES.find((d) => d.id === 'CAR-PL-409')!;
const display = DEVICES.find((d) => d.id === 'DISPLAY-409')!;

const crash = (now = Date.now(), extra: Record<string, any> = {}) =>
  sign(car.key, { id: car.id, e: 'accident.detected', seq: 1, p: { trigger: 'impact', gForce: 6.2, impactSeverity: 78, lat: 52.2297, lng: 21.0122 }, ...extra }, now);

describe('Signed message format', () => {
  it('matches a known HMAC-SHA256 vector (same as mbedTLS on the ESP32)', () => {
    // RFC 4231 test case 2
    expect(hmacHex('Jefe', 'what do ya want for nothing?')).toBe(
      '5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843',
    );
  });

  it('rejects forged, stale, replayed and unauthorised messages', () => {
    const opts = {
      keyFor: (id: string) => DEVICES.find((d) => d.id === id)?.key,
      allowed: (id: string, e: string) => DEVICES.find((d) => d.id === id)?.sends.includes(e) ?? false,
      nonces: new NonceCache(600_000),
      maxSkewSec: 120,
    };
    const good = crash();
    expect(verify(good, opts).ok).toBe(true);
    expect(verify(good, opts)).toMatchObject({ ok: false, reason: 'replayed_nonce' });

    const tampered = crash().replace('"gForce":6.2', '"gForce":9.9');
    expect(verify(tampered, opts)).toMatchObject({ ok: false, reason: 'bad_signature' });

    expect(verify(crash(Date.now() - 10 * 60_000), opts)).toMatchObject({ ok: false, reason: 'stale_timestamp' });
    expect(verify(sign('wrong-key', { id: 'CAR-XX-1', e: 'accident.detected', p: {} }), opts)).toMatchObject({ reason: 'unknown_device' });
    expect(verify(sign(car.key, { id: car.id, e: 'payment_processed', p: {} }), opts)).toMatchObject({ reason: 'event_not_allowed' });
    expect(verify('hello', opts)).toMatchObject({ reason: 'malformed' });
  });
});

describe('Device gateway', () => {
  it('turns a signed crash into the full claim flow and a signed display update', async () => {
    const flow = createInsureFlow({ baseDelayMs: 0 });
    const sent: { topic: string; payload: string }[] = [];
    flow.gateway.setPublisher(async (topic, payload) => void sent.push({ topic, payload }));

    expect(flow.gateway.handle(crash()).ok).toBe(true);
    await flow.bus.settle();

    const names = flow.bus.log.map((e) => e.name);
    expect(names).toContain('device.online');
    expect(names).toContain('accident.detected');
    expect(names).toContain('emergency.dispatched');
    const evt = flow.bus.log.find((e) => e.name === 'accident.detected')!;
    expect(evt.payload).toMatchObject({ vehicleId: 'CAR-PL-409', signed: true, gForce: 6.2 });

    // the display gets signed messages it can verify with its own key
    expect(sent.length).toBeGreaterThanOrEqual(2);
    expect(sent.every((s) => s.topic === topics.display('CAR-PL-409'))).toBe(true);
    const opts = { keyFor: () => display.key, allowed: () => true, nonces: new NonceCache(60_000), maxSkewSec: 120 };
    const first = verify(sent[0]!.payload, opts);
    expect(first.ok && first.msg.e).toBe('emergency.dispatched');
    const last = verify(sent[sent.length - 1]!.payload, opts);
    expect(last.ok && last.msg.p.status).toBe('Under Review');
  });

  it('records a security alert for a tampered message and does not open a claim', async () => {
    const flow = createInsureFlow({ baseDelayMs: 0 });
    const result = flow.gateway.handle(crash().replace('"lat":52.2297', '"lat":48.8566'));
    await flow.bus.settle();
    expect(result).toEqual({ ok: false, reason: 'bad_signature' });
    expect(flow.model.claims.size).toBe(0);
    expect(flow.model.alerts[0]).toMatchObject({ ruleId: 'FORGED_DEVICE_MESSAGE', severity: 'critical' });
  });

  it('heartbeats keep the device online; silence makes it go offline', async () => {
    let now = Date.now();
    const flow = createInsureFlow({ baseDelayMs: 0 });
    // a gateway with a controllable clock
    const { DeviceGateway } = await import('../src/devices/gateway');
    const gw = new DeviceGateway(flow.bus, () => now);
    gw.handle(sign(car.key, { id: car.id, e: 'device.heartbeat', p: { rssi: -60, uptimeS: 12 } }, now));
    expect(gw.devices().find((d) => d.id === car.id)).toMatchObject({ online: true, rssi: -60 });

    now += OFFLINE_AFTER_MS + 1000;
    gw.tick();
    await flow.bus.settle();
    expect(gw.devices().find((d) => d.id === car.id)!.online).toBe(false);
    expect(flow.model.alerts[0]?.ruleId).toBe('DEVICE_OFFLINE');
    // heartbeats themselves are not written to the event log
    expect(flow.bus.log.map((e) => e.name)).toEqual(['device.online', 'device.offline']);
  });

  it('dead-letters display updates while the broker is down, and recovers them', async () => {
    const flow = createInsureFlow({ baseDelayMs: 0, maxAttempts: 2 });
    let up = false;
    flow.gateway.setPublisher(async () => {
      if (!up) throw new Error('MQTT broker disconnected');
    });
    flow.gateway.handle(crash());
    await flow.bus.settle();
    const dl = flow.bus.deadLetters.filter((d) => d.handler === 'driver-display');
    expect(dl.length).toBeGreaterThan(0);
    up = true;
    for (const d of dl) expect((await flow.bus.retryDeadLetter(d.id)).ok).toBe(true);
    expect(flow.bus.deadLetters).toHaveLength(0);
  });
});

describe('MQTT end to end (local broker)', () => {
  let cleanup: (() => Promise<void>)[] = [];
  afterEach(async () => {
    for (const c of cleanup.reverse()) await c();
    cleanup = [];
  });

  it('car → broker → InsureFlow → broker → display', async () => {
    const broker = await Aedes.createBroker();
    const server = net.createServer(broker.handle);
    await new Promise<void>((r) => server.listen(0, r));
    const port = (server.address() as net.AddressInfo).port;
    cleanup.push(async () => {
      await new Promise<void>((r) => server.close(() => r()));
      await new Promise<void>((r) => broker.close(() => r()));
    });

    const flow = createInsureFlow({ baseDelayMs: 0 });
    const bridge = startMqttBridge(flow.gateway, `mqtt://127.0.0.1:${port}`);
    cleanup.push(async () => void (await bridge.stop()));

    const displayClient = await mqtt.connectAsync(`mqtt://127.0.0.1:${port}`);
    cleanup.push(async () => void (await displayClient.endAsync(true)));
    const received: string[] = [];
    displayClient.on('message', (_t, b) => received.push(b.toString()));
    await displayClient.subscribeAsync(topics.display('CAR-PL-409'), { qos: 1 });

    const carClient = await mqtt.connectAsync(`mqtt://127.0.0.1:${port}`);
    cleanup.push(async () => void (await carClient.endAsync(true)));
    while (!bridge.status.connected) await new Promise((r) => setTimeout(r, 20));
    await new Promise((r) => setTimeout(r, 100)); // let the backend's subscription settle
    await carClient.publishAsync(topics.carEvents('CAR-PL-409'), crash(), { qos: 1 });

    for (let i = 0; i < 100 && received.length < 2; i++) await new Promise((r) => setTimeout(r, 20));
    expect(flow.model.dispatches).toHaveLength(1);
    expect(received.some((m) => m.includes('"e":"emergency.dispatched"'))).toBe(true);
  });
});
