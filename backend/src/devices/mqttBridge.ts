import mqtt from 'mqtt';
import type { DeviceGateway } from './gateway';
import { topics } from './registry';

export interface MqttStatus {
  enabled: boolean;
  url: string | null;
  connected: boolean;
  lastError: string | null;
}

/**
 * Connects the device gateway to an MQTT broker.
 * MQTT_URL=off disables it (the HTTP endpoints still work).
 */
export function startMqttBridge(gateway: DeviceGateway, url = process.env.MQTT_URL ?? 'mqtt://broker.hivemq.com:1883') {
  const status: MqttStatus = { enabled: url !== 'off', url: url === 'off' ? null : url, connected: false, lastError: null };
  const timer = setInterval(() => gateway.tick(), 5000);
  if (!status.enabled) return { status, stop: () => clearInterval(timer) };

  const client = mqtt.connect(url, {
    clientId: `insureflow-backend-${Math.random().toString(16).slice(2, 8)}`,
    reconnectPeriod: 3000,
    connectTimeout: 8000,
  });

  gateway.setPublisher(async (topic, payload) => {
    if (!client.connected) throw new Error('MQTT broker disconnected: display update not delivered');
    await client.publishAsync(topic, payload, { qos: 1 });
  });

  client.on('connect', () => {
    status.connected = true;
    status.lastError = null;
    client.subscribe(topics.carEvents(), { qos: 1 });
    console.log(`MQTT connected to ${url}, listening on ${topics.carEvents()}`);
  });
  client.on('close', () => (status.connected = false));
  client.on('error', (err) => (status.lastError = err.message));
  client.on('message', (_topic, buf) => gateway.handle(buf.toString('utf8')));

  return {
    status,
    stop: async () => {
      clearInterval(timer);
      await client.endAsync(true);
    },
  };
}
