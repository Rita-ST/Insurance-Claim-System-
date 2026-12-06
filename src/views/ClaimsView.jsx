import { useEffect, useMemo, useState } from 'react';
import { Plus, X, Upload, UserCheck, Check, Ban, Banknote, Car, Globe } from 'lucide-react';
import { api, shortTime, zl, SOURCE_LABEL } from '../live';
import { Button, ClaimStatus, Empty, EventName, Panel, RiskMeter, Severity } from '../components/ui';

const ADJUSTERS = ['Katarzyna Mazur', 'Tomasz Wójcik', 'Agnieszka Kamińska'];
const today = () => new Date().toISOString().slice(0, 10);

function NewClaimForm({ onDone }) {
  const [form, setForm] = useState({
    customerName: '',
    customerEmail: '',
    policyNumber: 'POL-',
    vehicleReg: '',
    accidentDate: today(),
    estimatedAmount: '',
    description: '',
    documentName: '',
  });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const { claimId } = await api('/api/claims', form);
      onDone(claimId);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const field = 'mt-1 w-full rounded-lg border border-line bg-white px-3 py-2 text-sm focus:border-gold focus:outline-none';
  return (
    <Panel title="File a claim" aside={<button onClick={() => onDone(null)} aria-label="Close form"><X size={16} /></button>}>
      <form onSubmit={submit} className="grid gap-4 p-5 sm:grid-cols-2">
        <label className="text-sm font-medium">Full name<input required className={field} value={form.customerName} onChange={set('customerName')} /></label>
        <label className="text-sm font-medium">E-mail<input required type="email" className={field} value={form.customerEmail} onChange={set('customerEmail')} /></label>
        <label className="text-sm font-medium">Policy number<input required className={`${field} font-mono`} value={form.policyNumber} onChange={set('policyNumber')} /></label>
        <label className="text-sm font-medium">Vehicle registration<input className={`${field} font-mono`} value={form.vehicleReg} onChange={set('vehicleReg')} placeholder="WA 12345" /></label>
        <label className="text-sm font-medium">Accident date<input required type="date" className={field} value={form.accidentDate} onChange={set('accidentDate')} /></label>
        <label className="text-sm font-medium">Estimated damage (zł)<input required type="number" min="1" className={field} value={form.estimatedAmount} onChange={set('estimatedAmount')} /></label>
        <label className="text-sm font-medium sm:col-span-2">What happened?<textarea required rows={3} className={field} value={form.description} onChange={set('description')} /></label>
        <label className="text-sm font-medium">Photo or document (file name)<input className={field} value={form.documentName} onChange={set('documentName')} placeholder="damage-photo.jpg" /></label>
        <div className="flex items-end justify-end gap-3">
          {error && <p className="text-sm text-alert">{error}</p>}
          <Button type="submit" variant="gold" disabled={busy}>{busy ? 'Submitting' : 'Submit claim'}</Button>
        </div>
      </form>
    </Panel>
  );
}

/** Turns a flat list of events into a causation tree. */
function buildTree(events) {
  const children = new Map();
  const ids = new Set(events.map((e) => e.id));
  const roots = [];
  for (const e of events) {
    if (e.causationId && ids.has(e.causationId)) {
      if (!children.has(e.causationId)) children.set(e.causationId, []);
      children.get(e.causationId).push(e);
    } else roots.push(e);
  }
  const flat = [];
  const walk = (e, depth) => {
    flat.push({ e, depth });
    for (const c of children.get(e.id) ?? []) walk(c, depth + 1);
  };
  roots.forEach((r) => walk(r, 0));
  return flat;
}

function ClaimDetail({ claimId, live, onClose }) {
  const claim = live.state.claims.find((c) => c.id === claimId);
  const [timeline, setTimeline] = useState([]);
  const [adjuster, setAdjuster] = useState(ADJUSTERS[0]);
  const [doc, setDoc] = useState('');
  const [error, setError] = useState('');

  const flowEvents = useMemo(
    () => (claim ? live.events.filter((e) => e.correlationId === claim.correlationId) : []),
    [live.events, claim],
  );
  useEffect(() => {
    if (!claim) return;
    api(`/api/claims/${claim.id}/timeline`).then((r) => setTimeline(r.events)).catch(() => {});
  }, [claim?.id, flowEvents.length]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!claim) return null;
  const act = (path, body = {}) => api(`/api/claims/${claim.id}/${path}`, body).then(() => setError('')).catch((e) => setError(e.message));
  const closed = ['Rejected', 'Paid'].includes(claim.status);

  return (
    <Panel
      title={
        <span className="flex items-center gap-3">
          <span className="font-mono">{claim.id}</span>
          <ClaimStatus status={claim.status} />
        </span>
      }
      aside={<button onClick={onClose} aria-label="Close claim"><X size={16} /></button>}
    >
      <div className="grid gap-5 p-5">
        <dl className="grid grid-cols-2 gap-x-6 gap-y-3 text-sm">
          <div><dt className="text-xs text-muted">Customer</dt><dd className="font-medium">{claim.customerName}</dd></div>
          <div><dt className="text-xs text-muted">Policy</dt><dd className="font-mono">{claim.policyNumber}</dd></div>
          <div><dt className="text-xs text-muted">Vehicle</dt><dd className="font-mono">{claim.vehicleReg || '—'}</dd></div>
          <div><dt className="text-xs text-muted">Amount</dt><dd className="font-medium">{zl(claim.estimatedAmount)}</dd></div>
          <div><dt className="text-xs text-muted">Adjuster</dt><dd>{claim.assignedAdjuster ?? 'Not assigned'}</dd></div>
          <div><dt className="text-xs text-muted">Risk score</dt><dd><RiskMeter score={claim.riskScore} /></dd></div>
          <div className="col-span-2"><dt className="text-xs text-muted">What happened</dt><dd>{claim.description}</dd></div>
          {claim.documents.length > 0 && (
            <div className="col-span-2"><dt className="text-xs text-muted">Documents</dt><dd>{claim.documents.map((d) => d.name).join(', ')}</dd></div>
          )}
          {claim.rejectionReason && (
            <div className="col-span-2"><dt className="text-xs text-muted">Rejected because</dt><dd>{claim.rejectionReason}</dd></div>
          )}
        </dl>

        {claim.fraudSignals.length > 0 && (
          <div className="rounded-lg border border-alert/25 bg-alert-soft/50 p-4">
            <p className="text-sm font-semibold text-alert">Security signals</p>
            <ul className="mt-2 grid gap-2">
              {claim.fraudSignals.map((s) => (
                <li key={s.eventId} className="flex items-start gap-2 text-sm">
                  <Severity level={s.severity} />
                  <span><span className="font-mono text-xs">{s.ruleId}</span> {s.reason}</span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {!closed && (
          <div className="grid gap-3 rounded-lg bg-sand/60 p-4">
            <p className="text-sm font-semibold">Staff actions</p>
            <div className="flex flex-wrap items-center gap-2">
              <select value={adjuster} onChange={(e) => setAdjuster(e.target.value)} className="rounded-lg border border-line bg-white px-2 py-2 text-sm" aria-label="Adjuster">
                {ADJUSTERS.map((a) => <option key={a}>{a}</option>)}
              </select>
              <Button variant="ghost" onClick={() => act('assign', { adjusterName: adjuster })}><UserCheck size={15} /> Assign</Button>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input value={doc} onChange={(e) => setDoc(e.target.value)} placeholder="police-report.pdf" className="rounded-lg border border-line bg-white px-3 py-2 text-sm" aria-label="Document file name" />
              <Button variant="ghost" disabled={!doc} onClick={() => act('documents', { fileName: doc }).then(() => setDoc(''))}><Upload size={15} /> Add document</Button>
            </div>
            <div className="flex flex-wrap gap-2">
              {claim.status !== 'Approved' && <Button onClick={() => act('decision', { decision: 'approve' })}><Check size={15} /> Approve</Button>}
              {claim.status === 'Approved' && <Button variant="gold" onClick={() => act('pay')}><Banknote size={15} /> Pay {zl(claim.estimatedAmount)}</Button>}
              <Button variant="danger" onClick={() => act('decision', { decision: 'reject', reason: 'Rejected by staff review' })}><Ban size={15} /> Reject</Button>
            </div>
            {error && <p className="text-sm text-alert">{error}</p>}
          </div>
        )}

        <div>
          <p className="text-sm font-semibold">Event chain</p>
          <p className="text-xs text-muted">Every event in flow <span className="font-mono">{claim.correlationId}</span>, indented under the event that caused it.</p>
          <ol className="mt-3 grid gap-1.5">
            {buildTree(timeline).map(({ e, depth }) => (
              <li key={e.id} className="flex items-center gap-2 text-sm" style={{ paddingLeft: depth * 18 }}>
                {depth > 0 && <span className="text-line">└</span>}
                <EventName name={e.name} />
                <span className="truncate text-xs text-muted">
                  {shortTime(e.timestamp)} · {e.source === 'handler' ? e.emittedBy : SOURCE_LABEL[e.source]}
                  {e.status === 'dead_lettered' ? ' · a handler failed' : ''}
                </span>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </Panel>
  );
}

export default function ClaimsView({ live, openClaim, setOpenClaim }) {
  const [creating, setCreating] = useState(false);
  const [filter, setFilter] = useState('All');
  const claims = live.state.claims.filter((c) => filter === 'All' || c.status === filter);
  const filters = ['All', 'Under Review', 'Flagged', 'Approved', 'Paid', 'Rejected'];

  return (
    <div className="flex flex-col gap-5">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Claims</h1>
          <p className="mt-1 text-sm text-muted">This list is a projection: it is rebuilt from the event log, never edited directly.</p>
        </div>
        {!creating && <Button variant="gold" onClick={() => setCreating(true)}><Plus size={15} /> File a claim</Button>}
      </header>

      {creating && <NewClaimForm onDone={(id) => { setCreating(false); if (id) setOpenClaim(id); }} />}

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_460px] xl:items-start">
        <Panel
          title={`${claims.length} ${claims.length === 1 ? 'claim' : 'claims'}`}
          aside={
            <div className="flex flex-wrap gap-1" role="group" aria-label="Filter by status">
              {filters.map((f) => (
                <button key={f} onClick={() => setFilter(f)} aria-pressed={filter === f} className={`rounded-full px-2.5 py-1 text-xs ${filter === f ? 'bg-ink text-cream' : 'text-muted hover:bg-sand'}`}>
                  {f}
                </button>
              ))}
            </div>
          }
        >
          {claims.length === 0 ? (
            <Empty>No claims here yet. File one, or run a scenario from Live events.</Empty>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] text-sm">
                <thead className="text-left text-xs text-muted">
                  <tr><th className="px-5 py-2 font-medium">Claim</th><th className="py-2 font-medium">Customer</th><th className="py-2 font-medium">Amount</th><th className="py-2 font-medium">Risk</th><th className="py-2 pr-5 font-medium">Status</th></tr>
                </thead>
                <tbody className="divide-y divide-line/70">
                  {claims.map((c) => (
                    <tr key={c.id} onClick={() => setOpenClaim(c.id)} className={`cursor-pointer hover:bg-cream ${openClaim === c.id ? 'bg-gold-soft/50' : ''}`}>
                      <td className="px-5 py-3">
                        <button className="flex items-center gap-2 font-mono text-[13px]" onClick={() => setOpenClaim(c.id)}>
                          {c.channel === 'telematics' ? <Car size={14} className="text-device" aria-label="from ESP32" /> : <Globe size={14} className="text-muted" aria-label="from web" />}
                          {c.id}
                        </button>
                      </td>
                      <td className="py-3">{c.customerName}<p className="text-xs text-muted">{c.policyNumber}</p></td>
                      <td className="py-3 tabular-nums">{zl(c.estimatedAmount)}</td>
                      <td className="py-3"><RiskMeter score={c.riskScore} /></td>
                      <td className="py-3 pr-5"><ClaimStatus status={c.status} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
        {openClaim && <ClaimDetail key={openClaim} claimId={openClaim} live={live} onClose={() => setOpenClaim(null)} />}
      </div>
    </div>
  );
}
