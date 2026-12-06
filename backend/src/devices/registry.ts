/**
 * Known devices and their keys.
 *
 * The defaults are DEMO keys so the Wokwi projects work out of the box. They
 * are public (they are in the sketches), so a real deployment must override
 * them with environment variables and store the device copy in protected flash.
 */

export interface DeviceInfo {
  id: string;
  kind: 'telematics' | 'display';
  title: string;
  /** For displays: the car they belong to. */
  pairedWith?: string;
  key: string;
  /** Events this device may send. */
  sends: string[];
}

export const MQTT_PREFIX = process.env.MQTT_PREFIX ?? 'insureflow/rita-st';

export const DEVICES: DeviceInfo[] = [
  {
    id: 'CAR-PL-409',
    kind: 'telematics',
    title: 'Telematics box (car)',
    key: process.env.KEY_CAR_PL_409 ?? 'demo-telematics-key-CAR-PL-409',
    sends: ['device.heartbeat', 'accident.detected', 'driving.harsh_braking'],
  },
  {
    id: 'DISPLAY-409',
    kind: 'display',
    title: 'Driver display (dashboard)',
    pairedWith: 'CAR-PL-409',
    key: process.env.KEY_DISPLAY_409 ?? 'demo-display-key-DISPLAY-409',
    sends: [],
  },
];

export const topics = {
  /** Car → InsureFlow. `+` is the device id. */
  carEvents: (id = '+') => `${MQTT_PREFIX}/car/${id}/events`,
  /** InsureFlow → driver display of a car. */
  display: (carId: string) => `${MQTT_PREFIX}/car/${carId}/display`,
};

export const deviceById = (id: string) => DEVICES.find((d) => d.id === id);
export const displayFor = (carId: string) => DEVICES.find((d) => d.kind === 'display' && d.pairedWith === carId);
