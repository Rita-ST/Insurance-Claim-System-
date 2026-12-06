import { useEffect, useState } from 'react';
import { api } from '../live';
import { EventName, Panel } from '../components/ui';

const STEPS = [
  ['A producer publishes an event', 'The customer form, a staff button or an ESP32 in the car sends a command. The API validates it and publishes one immutable event: a fact, such as claim_submitted.'],
  ['The bus appends it to the log', 'Every event gets an ID, a sequence number, a correlation ID shared by its whole flow, and the ID of the event that caused it.'],
  ['The read model is updated', 'Claims, alerts and notifications are a projection of the log. They are never edited directly, so the whole state can be rebuilt by replaying the events.'],
  ['Handlers react independently', 'Each handler subscribes to the events it cares about and may publish follow-up events. A failing handler is retried, then dead-lettered, without stopping the others.'],
  ['Security watches the same stream', 'The fraud detector subscribes like any other handler. It never blocks the flow: it raises fraud.suspected, and risk-escalation decides what happens next.'],
];

export default function HowItWorks() {
  const [catalog, setCatalog] = useState(null);
  useEffect(() => {
    api('/api/catalog').then(setCatalog).catch(() => {});
  }, []);

  const byEvent = {};
  for (const h of catalog?.handlers ?? []) (byEvent[h.eventName] ??= []).push(h.name);

  return (
    <div className="flex max-w-5xl flex-col gap-5">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">How it works</h1>
        <p className="mt-1 max-w-2xl text-sm text-muted">
          InsureFlow is built on event-driven architecture: components never call each other. They only publish and
          subscribe to events.
        </p>
      </header>

      <Panel title="The life of one event">
        <ol className="grid gap-4 p-5 md:grid-cols-5">
          {STEPS.map(([title, text], i) => (
            <li key={title} className="flex flex-col gap-2">
              <span className="flex h-7 w-7 items-center justify-center rounded-full bg-ink text-sm font-semibold text-cream">{i + 1}</span>
              <p className="text-sm font-semibold leading-snug">{title}</p>
              <p className="text-xs leading-relaxed text-muted">{text}</p>
            </li>
          ))}
        </ol>
      </Panel>

      <Panel title="Event catalog: who listens to what">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[560px] text-sm">
            <thead className="text-left text-xs text-muted">
              <tr>
                <th className="px-5 py-2 font-medium">Event</th>
                <th className="py-2 pr-5 font-medium">Subscribed handlers</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line/70">
              {(catalog?.events ?? []).map((name) => (
                <tr key={name}>
                  <td className="px-5 py-2.5"><EventName name={name} /></td>
                  <td className="py-2.5 pr-5 font-mono text-xs text-muted">
                    {(byEvent[name] ?? []).join(', ') || 'none (read model only)'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>

      <Panel title="Hardware: two ESP32 devices">
        <div className="grid gap-4 p-5 text-sm md:grid-cols-2">
          <div>
            <p className="font-semibold">Crash sensor (producer)</p>
            <p className="mt-1 text-muted">
              A CRASH/SOS button on an interrupt and a G-force slider. It sends <span className="font-mono">accident.detected</span> to{' '}
              <span className="font-mono">POST /api/accident-events</span>.
            </p>
          </div>
          <div>
            <p className="font-semibold">Dispatch alert (consumer)</p>
            <p className="mt-1 text-muted">
              Polls <span className="font-mono">GET /api/dispatch-latest</span> for <span className="font-mono">emergency.dispatched</span> and
              flashes red/blue LEDs with a siren.
            </p>
          </div>
        </div>
      </Panel>
    </div>
  );
}
