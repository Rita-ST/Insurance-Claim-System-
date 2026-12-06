import { useState } from 'react';
import { Car, Users, UserCheck, Play, X, Siren, Check, CircleAlert, Loader } from 'lucide-react';
import { api, shortTime, SOURCE_LABEL } from '../live';
import { EventName, Panel, Empty } from '../components/ui';

const HANDLERS = [
  ['policy-verifier', 'Checks the policy number'],
  ['risk-screener', 'Flags high-value or vague claims'],
  ['fraud-detector', 'Runs the fraud & threat rules'],
  ['risk-escalation', 'Puts risky claims on hold'],
  ['telematics-claim-opener', 'Crash → dispatch + claim'],
  ['customer-notifier', 'Writes customer messages'],
  ['email-gateway', 'Sends e-mail (external)'],
];

const PRODUCERS = [
  ['customer', 'Customer portal', Users],
  ['staff', 'Staff desk', UserCheck],
  ['device', 'ESP32 in the car', Car],
];

function Pipeline({ lastEvent, state }) {
  const active = new Set(lastEvent?.deliveries.map((d) => d.handler) ?? []);
  const origin = lastEvent?.source === 'handler' ? null : lastEvent?.source;
  const faults = new Set(state.faults);

  return (
    <div className="grid gap-3 lg:grid-cols-[1fr_1.35fr_1.3fr_0.9fr]" aria-label="Event pipeline">
      <Stage title="Producers" note="publish events">
        {PRODUCERS.map(([id, label, Icon]) => (
          <div key={id} className={`flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm ${origin === id ? 'bg-ink text-cream' : 'bg-sand/60'}`}>
            <Icon size={16} />
            {label}
          </div>
        ))}
        <div className={`rounded-lg px-3 py-2 text-sm ${lastEvent?.source === 'handler' ? 'bg-ink text-cream' : 'bg-sand/60'}`}>
          …and handlers, emitting follow-ups
        </div>
      </Stage>

      <Stage title="Event bus" note="ordered queue, one event at a time">
        {lastEvent ? (
          <div key={lastEvent.id} className="pulse rounded-lg border border-gold bg-cream p-4">
            <p className="text-xs text-muted">
              #{lastEvent.seq} · {shortTime(lastEvent.timestamp)} · from {SOURCE_LABEL[lastEvent.source]}
              {lastEvent.emittedBy ? ` (${lastEvent.emittedBy})` : ''}
            </p>
            <p className="mt-2 break-all font-mono text-xl font-medium leading-tight sm:text-2xl">{lastEvent.name}</p>
            <p className="mt-3 font-mono text-xs text-muted">
              {lastEvent.id} in flow {lastEvent.correlationId}
            </p>
          </div>
        ) : (
          <div className="rounded-lg border border-dashed border-line p-6 text-center text-sm text-muted">
            Waiting for the first event. Run a scenario below.
          </div>
        )}
      </Stage>

      <Stage title="Handlers" note="each one subscribes to events">
        <ul className="grid gap-1">
          {HANDLERS.map(([name, what]) => (
            <li
              key={name}
              className={`rounded-md px-2.5 py-1 ${
                faults.has(name) ? 'bg-alert-soft text-alert' : active.has(name) ? 'bg-gold-soft' : ''
              }`}
            >
              <p className="whitespace-nowrap font-mono text-[12.5px]">{name}</p>
              <p className={`truncate text-xs ${faults.has(name) ? 'text-alert' : 'text-muted'}`}>
                {faults.has(name) ? 'Down (chaos test)' : what}
              </p>
            </li>
          ))}
        </ul>
      </Stage>

      <Stage title="Read model" note="rebuilt from events">
        <Figure n={state.claims.length} label="claims" />
        <Figure n={state.stats.flagged ?? 0} label="on hold" tone={state.stats.flagged ? 'text-alert' : ''} />
        <Figure n={state.dispatches.length} label="emergency dispatches" />
        <Figure n={state.deadLetters.length} label="dead letters" tone={state.deadLetters.length ? 'text-alert' : ''} />
      </Stage>
    </div>
  );
}

function Stage({ title, note, children }) {
  return (
    <div className="flex flex-col gap-2 rounded-xl border border-line bg-white p-3">
      <div className="px-1">
        <p className="text-sm font-semibold">{title}</p>
        <p className="text-xs text-muted">{note}</p>
      </div>
      {children}
    </div>
  );
}

function Figure({ n, label, tone = '' }) {
  return (
    <p className="flex items-baseline gap-2 px-1">
      <span className={`text-2xl font-semibold tabular-nums ${tone}`}>{n}</span>
      <span className="text-sm text-muted">{label}</span>
    </p>
  );
}

function StatusIcon({ status }) {
  if (status === 'processed') return <Check size={15} className="text-ok" aria-label="processed" />;
  if (status === 'dead_lettered') return <CircleAlert size={15} className="text-alert" aria-label="dead-lettered" />;
  return <Loader size={15} className="animate-spin text-gold-dark" aria-label={status} />;
}

function Feed({ events, onOpenClaim }) {
  const [flow, setFlow] = useState(null);
  const shown = (flow ? events.filter((e) => e.correlationId === flow) : events).slice(0, 80);

  return (
    <Panel
      title={flow ? `One flow: ${flow}` : 'Event log, newest first'}
      aside={
        flow ? (
          <button onClick={() => setFlow(null)} className="flex items-center gap-1 text-sm text-muted hover:text-ink">
            <X size={14} /> Show all events
          </button>
        ) : (
          <span className="text-xs text-muted">Click a flow ID to follow one claim end to end</span>
        )
      }
    >
      {shown.length === 0 ? (
        <Empty>No events yet. Every click, form and ESP32 message will appear here as it happens.</Empty>
      ) : (
        <ol className="divide-y divide-line/70">
          {shown.map((e) => (
            <li key={e.id} className="arrive grid grid-cols-[auto_1fr_auto] items-center gap-x-3 gap-y-1 px-5 py-2.5 sm:grid-cols-[64px_minmax(0,1fr)_130px_110px_20px]">
              <time className="font-mono text-xs text-muted">{shortTime(e.timestamp)}</time>
              <div className="min-w-0">
                <EventName name={e.name} />
                <p className="mt-0.5 truncate text-xs text-muted">{describe(e)}</p>
              </div>
              <span className="hidden text-xs text-muted sm:block">
                {e.source === 'handler' ? `↳ ${e.emittedBy}` : SOURCE_LABEL[e.source]}
              </span>
              <button
                onClick={() => setFlow(e.correlationId)}
                className="hidden truncate text-left font-mono text-xs text-gold-dark hover:underline sm:block"
                title="Show only this flow"
              >
                {e.correlationId}
              </button>
              <div className="flex items-center justify-end gap-2">
                {e.payload.claimId && (
                  <button onClick={() => onOpenClaim(e.payload.claimId)} className="font-mono text-xs text-muted hover:text-ink sm:hidden">
                    {e.payload.claimId}
                  </button>
                )}
                <StatusIcon status={e.status} />
              </div>
            </li>
          ))}
        </ol>
      )}
    </Panel>
  );
}

function describe(e) {
  const p = e.payload;
  switch (e.name) {
    case 'claim_submitted':
      return `${p.claimId} · ${p.customerName} · ${p.policyNumber} · ${Number(p.estimatedAmount).toLocaleString('pl-PL')} zł`;
    case 'accident.detected':
      return `${p.vehicleId} · ${p.trigger} · ${p.impactSeverity}% G · GPS ${p.lat}, ${p.lng}`;
    case 'emergency.dispatched':
      return `Police on the way to ${p.vehicleId}, ETA ${p.etaMin} min`;
    case 'fraud.suspected':
      return `${p.ruleId} (${p.severity}): ${p.reason}`;
    case 'claim_flagged':
    case 'policy_verification_failed':
      return `${p.claimId} · ${p.reason}`;
    case 'customer_notified':
      return `To ${p.email}: ${p.message}`;
    case 'system.dead_lettered':
      return `${p.handler} failed on ${p.eventName}: ${p.error}`;
    case 'system.dead_letter_recovered':
      return `${p.handler} recovered for ${p.eventName}`;
    default:
      return [p.claimId, p.adjusterName, p.fileName, p.reference].filter(Boolean).join(' · ');
  }
}

function Scenarios() {
  const [running, setRunning] = useState(null);
  const run = async (id) => {
    setRunning(id);
    try {
      await api(`/api/admin/scenarios/${id}`, {});
    } finally {
      setTimeout(() => setRunning(null), 900);
    }
  };
  const list = [
    ['happy-path', 'Valid claim', 'Verified, moved to review, customer notified'],
    ['high-value', 'High-value claim', '55 000 zł: put on hold by the risk screener'],
    ['invalid-policy', 'Invalid policy', 'INVALID-99 is rejected automatically'],
    ['esp32-crash', 'ESP32 crash', 'SOS from CAR-PL-409: dispatch and auto-claim'],
    ['fraud-ring', 'Fraud ring', 'Repeat claims and a copied story on a second policy'],
    ['gps-spoof', 'GPS spoofing attack', 'Same car "crashes" in Berlin 4 s later, then replays'],
  ];
  return (
    <Panel title="Try it">
      <ul className="divide-y divide-line/70">
        {list.map(([id, title, what]) => (
          <li key={id} className="flex items-center gap-3 px-5 py-3">
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold">{title}</p>
              <p className="text-xs text-muted">{what}</p>
            </div>
            <button
              onClick={() => run(id)}
              disabled={running !== null}
              className="inline-flex items-center gap-1 rounded-lg border border-line px-2.5 py-1.5 text-xs font-semibold hover:border-gold hover:bg-gold-soft disabled:opacity-40"
              aria-label={`Run: ${title}`}
            >
              <Play size={12} /> {running === id ? 'Running' : 'Run'}
            </button>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

function Dispatches({ dispatches }) {
  if (!dispatches.length) return null;
  return (
    <Panel title="Emergency dispatches">
      <ul className="divide-y divide-line/70">
        {dispatches.slice(0, 4).map((d) => (
          <li key={d.eventId} className="flex items-start gap-3 px-5 py-3 text-sm">
            <Siren size={16} className="mt-0.5 text-alert" />
            <div>
              <p className="font-semibold">
                {d.vehicleId} · ETA {d.etaMin} min
              </p>
              <p className="text-xs text-muted">
                {shortTime(d.timestamp)} · GPS {d.lat}, {d.lng} · {d.claimId}
              </p>
            </div>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

export default function LiveView({ live, onOpenClaim }) {
  return (
    <div className="flex flex-col gap-5">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">Live events</h1>
        <p className="mt-1 max-w-2xl text-sm text-muted">
          Nothing in InsureFlow calls anything else directly. Every action becomes an event on the bus, and independent
          handlers react to it. Watch it happen.
        </p>
      </header>
      <Pipeline lastEvent={live.lastEvent} state={live.state} />
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_340px]">
        <Feed events={live.events} onOpenClaim={onOpenClaim} />
        <div className="flex flex-col gap-5">
          <Scenarios />
          <Dispatches dispatches={live.state.dispatches} />
        </div>
      </div>
    </div>
  );
}
