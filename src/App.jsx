import { useState } from 'react';
import { Activity, FileText, ShieldAlert, LifeBuoy, Workflow, Wifi, WifiOff } from 'lucide-react';
import { useLive } from './live';
import LiveView from './views/LiveView';
import ClaimsView from './views/ClaimsView';
import SecurityView from './views/SecurityView';
import ReliabilityView from './views/ReliabilityView';
import HowItWorks from './views/HowItWorks';

const VIEWS = [
  { id: 'live', label: 'Live events', icon: Activity },
  { id: 'claims', label: 'Claims', icon: FileText },
  { id: 'security', label: 'Fraud & threats', icon: ShieldAlert },
  { id: 'reliability', label: 'Reliability', icon: LifeBuoy },
  { id: 'how', label: 'How it works', icon: Workflow },
];

export default function App() {
  const live = useLive();
  const [view, setView] = useState('live');
  const [openClaim, setOpenClaim] = useState(null);
  const { stats } = live.state;

  const counts = { claims: live.state.claims.length, security: stats.alerts, reliability: stats.deadLetters };
  const goToClaim = (id) => {
    setOpenClaim(id);
    setView('claims');
  };

  return (
    <div className="min-h-screen md:grid md:grid-cols-[232px_1fr]">
      <aside className="flex flex-col gap-6 border-b border-line bg-ink px-4 py-5 text-cream md:sticky md:top-0 md:h-screen md:border-b-0">
        <div className="px-2">
          <p className="text-xl font-bold tracking-tight">
            Insure<span className="text-gold">Flow</span>
          </p>
          <p className="mt-1 text-xs leading-snug text-cream/60">Event-driven car insurance claims</p>
        </div>

        <nav className="flex gap-1 overflow-x-auto md:flex-col" aria-label="Sections">
          {VIEWS.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              onClick={() => setView(id)}
              aria-current={view === id ? 'page' : undefined}
              className={`flex shrink-0 items-center gap-3 rounded-lg px-3 py-2 text-left text-sm font-medium ${
                view === id ? 'bg-cream text-ink' : 'text-cream/75 hover:bg-white/10 hover:text-cream'
              }`}
            >
              <Icon size={17} strokeWidth={2} />
              <span className="flex-1">{label}</span>
              {counts[id] > 0 && (
                <span className={`rounded-full px-1.5 text-[11px] tabular-nums ${view === id ? 'bg-ink/10' : 'bg-white/15'}`}>
                  {counts[id]}
                </span>
              )}
            </button>
          ))}
        </nav>

        <div className="mt-auto hidden rounded-lg bg-white/5 px-3 py-3 text-xs text-cream/70 md:block">
          <p className="flex items-center gap-2 font-medium text-cream">
            {live.connected ? <Wifi size={14} className="text-gold" /> : <WifiOff size={14} />}
            {live.connected ? 'Live stream connected' : 'Backend offline'}
          </p>
          <p className="mt-1">
            {live.connected ? `${stats.events ?? 0} events in the log` : 'Start it with npm run dev:backend'}
          </p>
        </div>
      </aside>

      <main className="min-w-0 px-4 py-6 md:px-8">
        {!live.connected && (
          <div className="mb-5 rounded-lg border border-alert/30 bg-alert-soft px-4 py-3 text-sm text-alert">
            The UI can't reach the backend on port 4000. Run <code className="font-mono">npm run dev:all</code> from the
            project folder, then reload this page.
          </div>
        )}
        {view === 'live' && <LiveView live={live} onOpenClaim={goToClaim} />}
        {view === 'claims' && <ClaimsView live={live} openClaim={openClaim} setOpenClaim={setOpenClaim} />}
        {view === 'security' && <SecurityView live={live} onOpenClaim={goToClaim} />}
        {view === 'reliability' && <ReliabilityView live={live} />}
        {view === 'how' && <HowItWorks />}
      </main>
    </div>
  );
}
