// Every figure here is computed from the vault events actually read; no estimates and no placeholder history.
import { useState } from 'react';
import { useDashboard } from '../context';
import { requestFor } from '../data';
import { usd } from '../format';
import { available } from '../model';
import { Empty } from '../ui';

const RANGES = { '7 days': 7, '30 days': 30, '90 days': 90 } as const;
const DAY = 86_400;

export default function Reports() {
  const d = useDashboard();
  const [range, setRange] = useState<keyof typeof RANGES>('30 days');
  const now = Date.now() / 1000;
  const inRange = d.activity.filter((a) => a.time && a.time >= now - RANGES[range] * DAY);
  const deposits = inRange.filter((a) => a.kind === 'deposit');
  const payments = inRange.filter((a) => a.kind === 'payment');
  const total = (list: typeof inRange) => list.reduce((t, a) => t + (a.amount ? (a.amount < 0n ? -a.amount : a.amount) : 0n), 0n);

  // Time from a deposit to each payment it set off, following Reactive's record of what caused each request
  // (one payment can set off the next). Payments set off by a due date say nothing about speed and are left out.
  const causeOf = (payment: (typeof payments)[number]) => {
    const request = requestFor(d.reactive?.requests ?? [], payment);
    return request && d.activity.find((a) => a.tx === request.originTx && (a.kind === 'deposit' || a.kind === 'payment') && a.block < payment.block);
  };
  const waits = payments.flatMap((p) => {
    let cause = causeOf(p);
    while (cause?.kind === 'payment') cause = causeOf(cause);
    return cause?.time && p.time ? [p.time - cause.time] : [];
  });
  const avg = waits.length ? Math.round(waits.reduce((a, b) => a + b, 0) / waits.length) : undefined;
  const deferred = d.obligations.filter((o) => o.state === 'Deferred').length;
  const { balance, reserve } = d.vault;
  const covered = reserve ? Number(((balance - available(balance, reserve)) * 100n) / reserve) : undefined;

  const days = RANGES[range];
  const buckets = days === 7 ? 7 : 6;
  const width = (days / buckets) * DAY;
  const bars = Array.from({ length: buckets }, (_, i) => {
    const from = now - (buckets - i) * width;
    const pick = (list: typeof inRange) => total(list.filter((a) => a.time! >= from && a.time! < from + width + 1));
    return { label: new Date((from + width) * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }), dep: pick(deposits), paid: pick(payments) };
  });
  const max = bars.reduce((m, b) => (b.dep > m ? b.dep : b.paid > m ? b.paid : m), 0n);
  const height = (v: bigint) => (max ? `${Number((v * 100n) / max)}%` : '0%');

  return (
    <section className="col g20">
      <div className="head">
        <div className="col g6"><h2 className="title">Reports</h2><p className="muted">Computed from indexed vault events. Only data that exists is shown.</p></div>
        <div className="chips">{(Object.keys(RANGES) as (keyof typeof RANGES)[]).map((r) => <button key={r} type="button" className="chip" aria-pressed={range === r} onClick={() => setRange(r)}>{r}</button>)}</div>
      </div>
      <div className="grid grid-kpi">
        <div className="card pad"><span className="eyebrow">Total deposits</span><span className="mid">{usd(total(deposits))}</span></div>
        <div className="card pad"><span className="eyebrow">Settled obligations</span><span className="mid">{usd(total(payments))}</span><span className="faint" style={{ fontSize: 12 }}>{payments.length} payments</span></div>
        <div className="card pad"><span className="eyebrow">Outstanding commitments</span><span className="mid amber">{usd(d.vault.committed)}</span></div>
        <div className="card pad"><span className="eyebrow">Avg. settlement time</span><span className="mid">{avg === undefined ? '—' : `${avg}s`}</span><span className="faint" style={{ fontSize: 12 }}>Deposit → confirmed payment</span></div>
        <div className="card pad"><span className="eyebrow">Reserve covered</span><span className="mid green">{covered === undefined ? '—' : `${covered}%`}</span><span style={{ display: 'block', height: 6, borderRadius: 6, background: 'var(--raised)', overflow: 'hidden' }}><span style={{ display: 'block', height: '100%', width: `${covered ?? 0}%`, background: 'var(--green-deep)' }} /></span></div>
        <div className="card pad"><span className="eyebrow">Deferred obligations</span><span className="mid">{deferred}</span></div>
      </div>
      {max === 0n ? (
        <Empty eyebrow="No data" title="No deposits or payments in this period.">The chart appears once the vault records activity.</Empty>
      ) : (
        <div className="card pad" style={{ gap: 16, padding: 20 }}>
          <div className="row between wrap g12"><strong style={{ fontWeight: 500, fontSize: 15 }}>Deposits vs. settlements</strong><span className="row g16 muted" style={{ fontSize: 12 }}><span className="row g6"><span className="swatch" style={{ background: 'var(--green)' }} />Deposits</span><span className="row g6"><span className="swatch" style={{ background: 'var(--text)', opacity: 0.5 }} />Settled</span></span></div>
          <div className="bars">{bars.map((b) => (<div key={b.label} title={`${b.label}: ${usd(b.dep)} deposited, ${usd(b.paid)} settled`}><span style={{ height: height(b.dep), background: 'var(--green)' }} /><span style={{ height: height(b.paid), background: 'var(--text)', opacity: 0.5 }} /></div>))}</div>
          <div className="row" style={{ gap: 'clamp(8px,3vw,28px)' }}>{bars.map((b) => <span key={b.label} className="grow mono faint" style={{ textAlign: 'center', fontSize: 11 }}>{b.label}</span>)}</div>
        </div>
      )}
    </section>
  );
}
