import { useEffect, useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { api, shortTime } from '../live';
import { Empty, Panel, RiskMeter, Severity, ClaimStatus } from '../components/ui';

export default function SecurityView({ live, onOpenClaim }) {
  const [rules, setRules] = useState([]);
  useEffect(() => {
    api('/api/catalog').then((c) => setRules(c.fraudRules)).catch(() => {});
  }, []);

  const { alerts, claims } = live.state;
  const hits = alerts.reduce((m, a) => ({ ...m, [a.ruleId]: (m[a.ruleId] ?? 0) + 1 }), {});
  const risky = claims.filter((c) => c.riskScore > 0).sort((a, b) => b.riskScore - a.riskScore).slice(0, 8);
  const critical = alerts.filter((a) => a.severity === 'critical' || a.severity === 'high').length;

  return (
    <div className="flex flex-col gap-5">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">Fraud & threats</h1>
        <p className="mt-1 max-w-2xl text-sm text-muted">
          The fraud detector is just another subscriber on the event bus. It checks every claim and every ESP32 message,
          raises <span className="font-mono">fraud.suspected</span>, and serious findings put the claim on hold
          automatically. Claims with a risk score of 60 or more cannot be approved.
        </p>
      </header>

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_380px]">
        <Panel
          title="Alerts"
          aside={<span className="text-xs text-muted">{alerts.length} total · {critical} high or critical</span>}
        >
          {alerts.length === 0 ? (
            <div className="flex flex-col items-center gap-2 px-5 py-10 text-center text-sm text-muted">
              <ShieldCheck size={22} className="text-ok" />
              No threats detected. Run "Fraud ring" or "GPS spoofing attack" on Live events to see the rules fire.
            </div>
          ) : (
            <ul className="divide-y divide-line/70">
              {alerts.map((a) => (
                <li key={a.id} className="arrive grid gap-1 px-5 py-3 sm:grid-cols-[90px_1fr_auto] sm:items-center sm:gap-4">
                  <Severity level={a.severity} />
                  <div className="min-w-0">
                    <p className="font-mono text-[13px] font-medium">{a.ruleId}</p>
                    <p className="text-sm text-muted">{a.reason}</p>
                  </div>
                  <div className="flex items-center gap-3 text-xs text-muted">
                    <span>{shortTime(a.timestamp)}</span>
                    {a.claimId && (
                      <button onClick={() => onOpenClaim(a.claimId)} className="font-mono text-gold-dark hover:underline">
                        {a.claimId}
                      </button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Panel>

        <div className="flex flex-col gap-5">
          <Panel title="Highest-risk claims">
            {risky.length === 0 ? (
              <Empty>Every claim has a risk score of 0.</Empty>
            ) : (
              <ul className="divide-y divide-line/70">
                {risky.map((c) => (
                  <li key={c.id}>
                    <button onClick={() => onOpenClaim(c.id)} className="flex w-full items-center gap-3 px-5 py-2.5 text-left hover:bg-cream">
                      <span className="flex-1 font-mono text-[13px]">{c.id}</span>
                      <ClaimStatus status={c.status} />
                      <RiskMeter score={c.riskScore} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Panel>

          <Panel title="Detection rules">
            <ul className="divide-y divide-line/70">
              {rules.map((r) => (
                <li key={r.id} className="px-5 py-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-[12.5px] font-medium">{r.id}</span>
                    <span className="flex items-center gap-2">
                      {hits[r.id] > 0 && <span className="text-xs tabular-nums text-alert">{hits[r.id]}×</span>}
                      <Severity level={r.severity} />
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-muted">
                    {r.description}. Checks <span className="font-mono">{r.appliesTo}</span>.
                  </p>
                </li>
              ))}
            </ul>
          </Panel>
        </div>
      </div>
    </div>
  );
}
