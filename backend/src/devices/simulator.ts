import type { DeviceGateway } from './gateway';
import { deviceById } from './registry';
import { sign } from './signing';

/**
 * Sends messages through the real gateway exactly as the ESP32 would, so the
 * device path can be demoed and tested without Wokwi. The attack modes show
 * what the gateway does with forged, replayed and old messages.
 */
export const SIMULATIONS = ['heartbeat', 'crash', 'harsh-braking', 'forged', 'replay', 'stale'] as const;
export type Simulation = (typeof SIMULATIONS)[number];

let seq = 1000;

export function simulateDevice(gateway: DeviceGateway, kind: Simulation, carId = 'CAR-PL-409') {
  const key = deviceById(carId)!.key;
  const crash = () =>
    sign(key, {
      id: carId,
      e: 'accident.detected',
      seq: ++seq,
      p: { trigger: 'high_g_impact', gForce: 6.4, impactSeverity: 80, lat: 52.2297, lng: 21.0122 },
    });

  switch (kind) {
    case 'heartbeat':
      return gateway.handle(sign(key, { id: carId, e: 'device.heartbeat', p: { rssi: -58, uptimeS: 120 } }));
    case 'crash':
      return gateway.handle(crash());
    case 'harsh-braking':
      return gateway.handle(sign(key, { id: carId, e: 'driving.harsh_braking', seq: ++seq, p: { decelG: 0.82, lat: 52.2297, lng: 21.0122 } }));
    case 'forged': {
      // An attacker changes the GPS position of a real message to stage a crash elsewhere
      return gateway.handle(crash().replace('"lat":52.2297', '"lat":48.8566'));
    }
    case 'replay': {
      // An attacker records a real message and sends it again
      const msg = crash();
      gateway.handle(msg);
      return gateway.handle(msg);
    }
    case 'stale':
      return gateway.handle(sign(key, { id: carId, e: 'accident.detected', seq: ++seq, p: { trigger: 'high_g_impact', gForce: 5, impactSeverity: 62, lat: 52.2297, lng: 21.0122 } }, Date.now() - 15 * 60_000));
  }
}
