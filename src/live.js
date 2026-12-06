import { useCallback, useEffect, useRef, useState } from 'react';

const BASE = import.meta.env.VITE_API_URL ?? '';

export async function api(path, body) {
  const res = await fetch(BASE + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status})`);
  return data;
}

const EMPTY = { claims: [], notifications: [], alerts: [], dispatches: [], deadLetters: [], faults: [], stats: {} };

/**
 * Subscribes to the backend's Server-Sent Events stream.
 * Events arrive as they are published and again when their status changes;
 * the read-model (claims, alerts, DLQ) is re-fetched shortly after.
 */
export function useLive() {
  const [events, setEvents] = useState([]);
  const [state, setState] = useState(EMPTY);
  const [connected, setConnected] = useState(false);
  const [lastEvent, setLastEvent] = useState(null);
  const timer = useRef(null);

  const refresh = useCallback(() => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => api('/api/state').then(setState).catch(() => {}), 120);
  }, []);

  useEffect(() => {
    const es = new EventSource(BASE + '/api/stream');
    es.onopen = () => {
      setConnected(true);
      refresh();
    };
    es.onerror = () => setConnected(false);
    es.onmessage = (msg) => {
      const n = JSON.parse(msg.data);
      if (n.type === 'hello') {
        setEvents([...n.events].reverse());
      } else if (n.type === 'event') {
        setEvents((prev) => {
          const i = prev.findIndex((e) => e.id === n.event.id);
          if (i === -1) return [n.event, ...prev].slice(0, 400);
          const next = prev.slice();
          next[i] = n.event;
          return next;
        });
        if (n.event.status === 'queued') setLastEvent(n.event);
      }
      refresh();
    };
    return () => es.close();
  }, [refresh]);

  return { events, state, connected, lastEvent, refresh };
}

export const shortTime = (iso) =>
  new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

export const zl = (n) => `${Number(n).toLocaleString('pl-PL')} zł`;

/** Which family an event belongs to; drives its colour everywhere. */
export function family(name) {
  if (name === 'fraud.suspected' || name === 'claim_flagged') return 'alert';
  if (name.startsWith('system.')) return 'system';
  if (name === 'accident.detected' || name === 'emergency.dispatched' || name.startsWith('kiosk')) return 'device';
  if (['claim_approved', 'payment_processed', 'policy_verified'].includes(name)) return 'ok';
  return 'claim';
}

export const FAMILY_STYLE = {
  alert: 'text-alert bg-alert-soft',
  system: 'text-ink bg-sand',
  device: 'text-device bg-device-soft',
  ok: 'text-ok bg-ok-soft',
  claim: 'text-gold-dark bg-gold-soft',
};

export const SOURCE_LABEL = {
  customer: 'Customer',
  staff: 'Staff',
  device: 'ESP32',
  handler: 'Handler',
  system: 'Platform',
};
