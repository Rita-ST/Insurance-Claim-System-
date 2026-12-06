import { useState } from 'react';
import { RotateCcw, History, Power, PowerOff } from 'lucide-react';
import { api, shortTime } from '../live';
import { Button, Empty, EventName, Panel } from '../components/ui';

export default function ReliabilityView({ live }) {
  const { deadLetters, faults } = live.state;
  const down = faults.includes('email-gateway');
  const [replay, setReplay] = useState(null);
  const [message, setMessage] = useState('');

  const toggle = () => api('/api/admin/faults', { handler: 'email-gateway', enabled: !down }).then(live.refresh);
  const retry = (id) =>
    api(`/api/dlq/${id}/retry`, {})
      .then(() => setMessage(`${id} delivered.`))
      .catch((e) => setMessage(`${id} still failing: ${e.message}`));
  const retryAll = async () => {
    for (const d of deadLetters) await retry(d.id);
  };
  const runReplay = () => api('/api/admin/replay', {}).then(setReplay);

  return (
    <div className="flex flex-col gap-5">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">Reliability</h1>
        <p className="mt-1 max-w-2xl text-sm text-muted">
          A failing handler is retried 3 times with exponential backoff (150, 300 ms). If it still fails, the delivery goes to
          the dead-letter queue and every other handler carries on. Nothing is lost: fix the problem, then retry.
        </p>
      </header>

      <div className="grid gap-5 lg:grid-cols-2">
        <Panel title="Chaos test: e-mail outage">
          <div className="flex flex-col gap-4 p-5">
            <p className="text-sm text-muted">
              Take the external e-mail gateway down, then file a claim. The claim is still verified and screened; only the
              customer e-mails pile up in the dead-letter queue.
            </p>
            <div className="flex items-center gap-4">
              <Button variant={down ? 'gold' : 'danger'} onClick={toggle}>
                {down ? <Power size={15} /> : <PowerOff size={15} />}
                {down ? 'Bring e-mail back online' : 'Take e-mail offline'}
              </Button>
              <span className={`text-sm font-medium ${down ? 'text-alert' : 'text-ok'}`}>
                email-gateway is {down ? 'down' : 'up'}
              </span>
            </div>
          </div>
        </Panel>

        <Panel title="Replay the event log">
          <div className="flex flex-col gap-4 p-5">
            <p className="text-sm text-muted">
              Throw away all claims, alerts and notifications, then rebuild them from the log, event by event. If the
              result matches, the log really is the source of truth.
            </p>
            <div className="flex flex-wrap items-center gap-4">
              <Button onClick={runReplay}><History size={15} /> Rebuild from events</Button>
              {replay && (
                <span className="text-sm">
                  {replay.eventsReplayed} events → {replay.claims} claims in {replay.durationMs} ms.{' '}
                  <span className={replay.consistent ? 'font-semibold text-ok' : 'font-semibold text-alert'}>
                    {replay.consistent ? 'Identical state.' : 'State differs!'}
                  </span>
                </span>
              )}
            </div>
          </div>
        </Panel>
      </div>

      <Panel
        title={`Dead-letter queue (${deadLetters.length})`}
        aside={
          deadLetters.length > 0 && (
            <Button variant="ghost" onClick={retryAll} disabled={down} title={down ? 'Bring e-mail back online first' : undefined}>
              <RotateCcw size={14} /> Retry all
            </Button>
          )
        }
      >
        {message && <p className="border-b border-line px-5 py-2 text-sm text-muted">{message}</p>}
        {deadLetters.length === 0 ? (
          <Empty>The queue is empty. Every delivery succeeded.</Empty>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-sm">
              <thead className="text-left text-xs text-muted">
                <tr>
                  <th className="px-5 py-2 font-medium">Entry</th>
                  <th className="py-2 font-medium">Event</th>
                  <th className="py-2 font-medium">Handler</th>
                  <th className="py-2 font-medium">Error</th>
                  <th className="py-2 font-medium">Tries</th>
                  <th className="py-2 pr-5" />
                </tr>
              </thead>
              <tbody className="divide-y divide-line/70">
                {deadLetters.map((d) => (
                  <tr key={d.id}>
                    <td className="px-5 py-3 font-mono text-xs">{d.id}<p className="text-muted">{shortTime(d.failedAt)}</p></td>
                    <td className="py-3"><EventName name={d.eventName} /></td>
                    <td className="py-3 font-mono text-xs">{d.handler}</td>
                    <td className="max-w-xs py-3 text-xs text-alert">{d.error}</td>
                    <td className="py-3 tabular-nums">{d.attempts}</td>
                    <td className="py-3 pr-5 text-right">
                      <Button variant="ghost" onClick={() => retry(d.id)}><RotateCcw size={14} /> Retry</Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </div>
  );
}
