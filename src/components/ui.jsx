import { FAMILY_STYLE, family } from '../live';

export function EventName({ name, className = '' }) {
  return (
    <span className={`inline-block rounded px-1.5 py-0.5 font-mono text-[12px] leading-5 ${FAMILY_STYLE[family(name)]} ${className}`}>
      {name}
    </span>
  );
}

const STATUS_STYLE = {
  Submitted: 'bg-sand text-ink',
  'Under Review': 'bg-gold-soft text-gold-dark',
  Flagged: 'bg-alert-soft text-alert',
  Approved: 'bg-ok-soft text-ok',
  Paid: 'bg-ok text-white',
  Rejected: 'bg-ink text-cream',
};

export function ClaimStatus({ status }) {
  return <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${STATUS_STYLE[status] ?? 'bg-sand'}`}>{status}</span>;
}

const SEVERITY_STYLE = {
  low: 'bg-sand text-muted',
  medium: 'bg-gold-soft text-gold-dark',
  high: 'bg-alert-soft text-alert',
  critical: 'bg-alert text-white',
};

export function Severity({ level }) {
  return <span className={`rounded px-2 py-0.5 text-xs font-semibold capitalize ${SEVERITY_STYLE[level]}`}>{level}</span>;
}

export function RiskMeter({ score }) {
  const tone = score >= 60 ? 'bg-alert' : score >= 30 ? 'bg-gold' : 'bg-ok';
  return (
    <div className="flex items-center gap-2" title={`Risk score ${score} / 100`}>
      <div className="h-1.5 w-16 overflow-hidden rounded-full bg-sand">
        <div className={`h-full ${tone}`} style={{ width: `${Math.max(score, 3)}%` }} />
      </div>
      <span className="w-6 text-right text-xs tabular-nums text-muted">{score}</span>
    </div>
  );
}

export function Button({ variant = 'primary', className = '', ...props }) {
  const styles = {
    primary: 'bg-ink text-cream hover:bg-black',
    gold: 'bg-gold text-ink hover:bg-gold-dark hover:text-cream',
    ghost: 'border border-line bg-white hover:border-gold',
    danger: 'border border-alert/30 bg-alert-soft text-alert hover:bg-alert hover:text-white',
  };
  return (
    <button
      className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${styles[variant]} ${className}`}
      {...props}
    />
  );
}

export function Panel({ title, aside, children, className = '' }) {
  return (
    <section className={`rounded-xl border border-line bg-white ${className}`}>
      {title && (
        <header className="flex items-center justify-between gap-4 border-b border-line px-5 py-3">
          <h2 className="text-[15px] font-semibold">{title}</h2>
          {aside}
        </header>
      )}
      {children}
    </section>
  );
}

export function Empty({ children }) {
  return <p className="px-5 py-10 text-center text-sm text-muted">{children}</p>;
}
