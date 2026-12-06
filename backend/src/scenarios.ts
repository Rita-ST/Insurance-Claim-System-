import { randomUUID } from 'node:crypto';
import type { EventBus } from './events/eventBus';

/**
 * One-click demo scenarios. They publish exactly the same events the real
 * producers (web form, staff, ESP32) would, so the whole pipeline runs for real.
 */

export const SCENARIOS = [
  { id: 'happy-path', title: 'Valid claim', description: 'POL-8841, 12 500 zł: verified and moved to Under Review' },
  { id: 'high-value', title: 'High-value claim', description: '55 000 zł claim is flagged by the risk screener' },
  { id: 'invalid-policy', title: 'Invalid policy', description: 'INVALID-99 is rejected automatically' },
  { id: 'fraud-ring', title: 'Fraud ring', description: 'Repeated claims, a duplicate vehicle and copy-pasted descriptions' },
  { id: 'esp32-crash', title: 'ESP32 crash', description: 'Car CAR-PL-409 reports a crash in Warsaw: dispatch + auto-claim' },
  { id: 'gps-spoof', title: 'GPS spoofing attack', description: 'The same car "crashes" in Berlin 4 s later, then replays an old message' },
] as const;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const id = () => `CLM-${randomUUID().slice(0, 6).toUpperCase()}`;
const today = () => new Date().toISOString().slice(0, 10);

function claim(bus: EventBus, data: Record<string, any>) {
  return bus.publish('claim_submitted', { claimId: id(), channel: 'web', accidentDate: today(), ...data }, { source: 'customer' });
}

function crash(bus: EventBus, data: Record<string, any>) {
  return bus.publish(
    'accident.detected',
    { vehicleId: 'CAR-PL-409', trigger: 'high_g_impact', impactSeverity: 82, lat: 52.2297, lng: 21.0122, seq: 1, ...data },
    { source: 'device' },
  );
}

export async function runScenario(scenarioId: string, bus: EventBus): Promise<boolean> {
  const step = 350;
  switch (scenarioId) {
    case 'happy-path': {
      const e = claim(bus, {
        customerName: 'Anna Kowalska',
        customerEmail: 'anna.kowalska@example.com',
        policyNumber: 'POL-8841',
        vehicleReg: 'WA 12345',
        description: 'Rear-ended at a red light on Marszałkowska, bumper and boot damaged.',
        estimatedAmount: 12500,
      });
      await sleep(step);
      bus.publish('document_uploaded', { claimId: e.payload.claimId, fileName: 'bumper-photo.jpg' }, { correlationId: e.correlationId, source: 'customer' });
      return true;
    }
    case 'high-value':
      claim(bus, {
        customerName: 'Piotr Nowak',
        customerEmail: 'piotr.nowak@example.com',
        policyNumber: 'POL-5520',
        vehicleReg: 'KR 9X771',
        description: 'Total loss after a collision on the A4 motorway near Kraków.',
        estimatedAmount: 55000,
      });
      return true;
    case 'invalid-policy':
      claim(bus, {
        customerName: 'Jan Wiśniewski',
        customerEmail: 'jan.w@example.com',
        policyNumber: 'INVALID-99',
        vehicleReg: 'PO 44821',
        description: 'Side mirror broken in a parking garage in Poznań.',
        estimatedAmount: 1800,
      });
      return true;
    case 'fraud-ring': {
      const story = 'Hit by an unknown driver who fled the scene, front left wing and headlight destroyed.';
      for (let i = 0; i < 3; i++) {
        claim(bus, {
          customerName: 'Marek Zieliński',
          customerEmail: 'marek.z@example.com',
          policyNumber: 'POL-7777',
          vehicleReg: `GD ${1000 + i}`,
          description: i === 0 ? story : `Minor damage #${i} to the rear bumper while parking at a shopping centre.`,
          estimatedAmount: 9000 + i * 1500,
        });
        await sleep(step);
      }
      claim(bus, {
        customerName: 'Ewa Lewandowska',
        customerEmail: 'ewa.l@example.com',
        policyNumber: 'POL-3141',
        vehicleReg: 'GD 1000',
        description: story,
        estimatedAmount: 14000,
      });
      return true;
    }
    case 'esp32-crash': {
      // continue the real device's sequence numbers so this is not seen as a replay
      const last = [...bus.log].reverse().find((e) => e.name === 'accident.detected' && e.payload.vehicleId === 'CAR-PL-409');
      crash(bus, { seq: Number(last?.payload.seq ?? 0) + 1, trigger: 'manual_sos_button', impactSeverity: 64 });
      return true;
    }
    case 'gps-spoof': {
      const base = Math.floor(Date.now() / 1000) % 100000;
      crash(bus, { vehicleId: 'CAR-PL-777', seq: base + 1 });
      await sleep(4000);
      crash(bus, { vehicleId: 'CAR-PL-777', seq: base + 2, lat: 52.52, lng: 13.405 }); // Berlin
      await sleep(step);
      crash(bus, { vehicleId: 'CAR-PL-777', seq: base + 1, lat: 52.52, lng: 13.405 }); // replayed seq
      return true;
    }
    default:
      return false;
  }
}
