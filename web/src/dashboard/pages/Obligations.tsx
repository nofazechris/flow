import { useState } from 'react';
import { useDashboard } from '../context';
import { dateTime, short, usd } from '../format';
import { priorityLabel, byExecutionOrder, repeatLabel, type Obligation, type Status } from '../model';
import { ActivityIcon, Empty, Pill } from '../ui';
import { explorerAddress } from '../config';

// "Paid" lists payments rather than obligations: a repeating obligation stays scheduled after it is paid.
const FILTERS: Record<string, readonly Status[] | null> = {
  All: null, 'Awaiting approval': ['Awaiting approval'], Approved: ['Approved', 'Eligible', 'Executing'],
  Scheduled: ['Scheduled'], Deferred: ['Deferred'], Paid: ['Paid'], Cancelled: ['Cancelled'],
};

/** Every payment made from this account, newest first unless sorted by amount. */
function Payments({ query, byAmount, onClear }: { query: string; byAmount: boolean; onClear: () => void }) {
  const d = useDashboard();
  const all = d.activity.filter((a) => a.kind === 'payment').map((a) => ({ a, o: d.obligations.find((o) => o.id === a.obligationId) }));
  const size = (v: bigint | undefined) => (v === undefined ? 0n : v < 0n ? -v : v);
  const rows = all
    .filter(({ a, o }) => !query || `${o?.name ?? a.title} ${o?.recipient ?? ''} ${a.tx}`.toLowerCase().includes(query))
    .sort((x, y) => (byAmount ? Number(size(y.a.amount) - size(x.a.amount)) : 0));
  if (d.activityError) return <Empty eyebrow="Error" title="We couldn't load your payments.">The RPC endpoint didn&apos;t respond. Your funds are unaffected. Retrying automatically.</Empty>;
  if (all.length === 0) return <Empty eyebrow="No payments yet" title="Nothing has been paid yet.">Each payment appears here once the vault confirms it on-chain.</Empty>;
  if (rows.length === 0) return <div className="empty">No payments match this search.<button type="button" className="link" onClick={onClear}>Clear filters</button></div>;
  return (
    <>
      <div className="card" style={{ overflow: 'hidden' }}>
        <div className="list-row thead cols-obl"><span>Payment</span><span className="opt">Paid to</span><span className="opt2" style={{ textAlign: 'right' }}>Amount</span><span className="opt">Tx</span><span className="opt">Date &amp; time</span><span>Status</span></div>
        {rows.map(({ a, o }) => (
          <button key={a.key} type="button" className="list-row cols-obl" onClick={() => d.showTx(a)}>
            <span className="col g2"><span><strong style={{ fontWeight: 500 }}>{o?.name ?? a.title}</strong> <span className="mono faint" style={{ fontSize: 10.5 }}>#{String(a.obligationId)}{o?.interval ? ` · ↻ ${repeatLabel(o.interval).toLowerCase()}` : ''}</span></span><span className="ellipsis muted" style={{ fontSize: 12 }}>{usd(size(a.amount))} · {dateTime(a.time)}</span></span>
            <span className="opt mono muted" style={{ fontSize: 12 }}>{o ? short(o.recipient) : '—'}</span>
            <span className="opt2 mono" style={{ textAlign: 'right' }}>{usd(size(a.amount))}</span>
            <span className="opt mono green" style={{ fontSize: 12 }}>{short(a.tx)}</span>
            <span className="opt muted" style={{ fontSize: 12.5 }}>{dateTime(a.time)}</span>
            <span><Pill status="Paid" /></span>
          </button>
        ))}
      </div>
      <p className="faint" style={{ fontSize: 12.5 }}>Total paid: <span className="mono">{usd(all.reduce((t, { a }) => t + size(a.amount), 0n))}</span> in {all.length} {all.length === 1 ? 'payment' : 'payments'}. Select one to see its transaction and how Reactive triggered it.</p>
    </>
  );
}

export default function Obligations() {
  const d = useDashboard();
  const [filter, setFilter] = useState('All');
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState('Priority');
  const sum = (states: Status[]) => d.obligations.filter((o) => states.includes(o.state)).reduce((t, o) => t + o.amount, 0n);
  const count = (list: readonly Status[] | null) => (list ? d.obligations.filter((o) => list.includes(o.state)).length : d.obligations.length);
  const paymentCount = d.activity.filter((a) => a.kind === 'payment').length;
  const query = search.trim().toLowerCase();
  const rows = d.obligations
    .filter((o) => !FILTERS[filter] || FILTERS[filter]!.includes(o.state))
    .filter((o) => !query || `${o.name} ${o.recipient}`.toLowerCase().includes(query))
    .sort((a, b) => (sort === 'Amount' ? Number(b.amount - a.amount) : sort === 'Newest' ? Number(b.id - a.id) : byExecutionOrder(a, b) || Number(a.id - b.id)));

  return (
    <section className="col g20">
      <div className="head">
        <div className="col g6"><h2 className="title">Financial commitments</h2><p className="muted">Approved obligations settle in priority order — only when your reserve stays intact.</p></div>
        <button type="button" className="btn primary" onClick={() => d.open({ kind: 'create' })}>+ Create obligation</button>
      </div>
      <div className="strip">
        <div><span className="eyebrow">Total outstanding</span><span className="mid">{usd(d.vault.committed)}</span></div>
        <div><span className="eyebrow">Eligible now</span><span className="mid green">{usd(sum(['Eligible', 'Executing']))}</span></div>
        <div><span className="eyebrow">Deferred</span><span className="mid amber">{usd(sum(['Deferred']))}</span></div>
        <div><span className="eyebrow">Awaiting your approval</span><span className="mid">{count(['Awaiting approval'])}</span></div>
      </div>
      <div className="row between wrap g10">
        <div className="chips">{Object.entries(FILTERS).map(([label, list]) => (<button key={label} type="button" className="chip" aria-pressed={filter === label} onClick={() => setFilter(label)}>{label}<span className="mono faint" style={{ fontSize: 11 }}>{label === 'Paid' ? paymentCount : count(list)}</span></button>))}</div>
        <div className="row g8 wrap">
          <label className="search"><input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search name or address" aria-label="Search obligations" /></label>
          <label className="search">Sort<select value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sort obligations"><option value="Priority">Priority</option><option value="Amount">Amount ↓</option><option value="Newest">Newest</option></select></label>
        </div>
      </div>
      {d.obligations.length === 0 ? (
        <Empty eyebrow="No obligations yet" title="Tell FLOW what you owe." actions={<button type="button" className="btn primary" onClick={() => d.open({ kind: 'create' })}>Create obligation</button>}>Add a supplier, contractor or bill. Nothing is paid until you approve it — and never from your reserve.</Empty>
      ) : filter === 'Paid' ? (
        <Payments query={query} byAmount={sort === 'Amount'} onClear={() => { setFilter('All'); setSearch(''); }} />
      ) : rows.length === 0 ? (
        <div className="empty">No obligations match this filter.<button type="button" className="link" onClick={() => { setFilter('All'); setSearch(''); }}>Clear filters</button></div>
      ) : (
        <>
          <div className="card" style={{ overflow: 'hidden' }}>
            <div className="list-row thead cols-obl"><span>Obligation</span><span className="opt">Recipient</span><span className="opt2" style={{ textAlign: 'right' }}>Amount</span><span className="opt">Priority</span><span className="opt">Created</span><span>Status</span></div>
            {rows.map((o) => (
              <button key={String(o.id)} type="button" className="list-row cols-obl" onClick={() => d.go(`obligations/${o.id}`)}>
                <span className="col g2"><span><strong style={{ fontWeight: 500 }}>{o.name}</strong> <span className="mono faint" style={{ fontSize: 10.5 }}>#{String(o.id)}{o.interval ? ` · ↻ ${repeatLabel(o.interval).toLowerCase()}` : ''}</span></span><span className={`ellipsis ${o.state === 'Deferred' ? 'amber' : 'muted'}`} style={{ fontSize: 12 }}>{o.note}</span></span>
                <span className="opt mono muted" style={{ fontSize: 12 }}>{short(o.recipient)}</span>
                <span className="opt2 mono" style={{ textAlign: 'right' }}>{usd(o.amount)}</span>
                <span className="opt muted">{priorityLabel(o.priority)}</span>
                <span className="opt muted" style={{ fontSize: 12.5 }}>{dateTime(o.createdAt).split(' · ')[0]}</span>
                <span><Pill status={o.state} /></span>
              </button>
            ))}
          </div>
          <p className="faint" style={{ fontSize: 12.5 }}>Deferred is recoverable — the obligation stays approved and is re-evaluated on every deposit or reserve change.</p>
        </>
      )}
    </section>
  );
}

export function ObligationDetail({ id }: { id: bigint }) {
  const d = useDashboard();
  const o: Obligation | undefined = d.obligations.find((x) => x.id === id);
  const back = <button type="button" className="link muted" style={{ width: 'fit-content' }} onClick={() => d.go('obligations')}>← All obligations</button>;
  if (!o) return <section className="col g20">{back}<div className="empty">That obligation does not exist on your account.</div></section>;
  const history = d.activity.filter((a) => a.obligationId === o.id);
  const payment = history.find((a) => a.kind === 'payment');
  const href = explorerAddress(o.recipient);

  return (
    <section className="col g20">
      {back}
      <div className="head" style={{ alignItems: 'flex-start' }}>
        <div className="col g8">
          <div className="row g10"><span className="mono faint" style={{ fontSize: 11.5 }}>#{String(o.id)}</span><Pill status={o.state} /></div>
          <h2 className="title" style={{ fontSize: 'clamp(28px,3.2vw,40px)' }}>{o.name}</h2>
        </div>
        <div className="row g10 wrap">
          {payment && <button type="button" className="btn" onClick={() => d.showTx(payment)}>{o.interval ? 'Latest payment' : 'View transaction'}</button>}
          {(o.status === 1 || o.status === 2) && <button type="button" className="btn danger" onClick={() => d.open({ kind: 'cancel', id: o.id })}>{o.interval && o.status === 2 ? 'Stop repeating payments' : 'Cancel obligation'}</button>}
          {o.status === 1 && <button type="button" className="btn primary" onClick={() => d.open({ kind: 'approve', id: o.id })}>Approve obligation</button>}
        </div>
      </div>
      <div className="grid grid-2">
        <div className="card">
          <div className="col g6" style={{ padding: '20px 20px 16px' }}><span className="eyebrow">Amount</span><span className="mono" style={{ fontSize: 38 }}>{usd(o.amount)} <span className="faint" style={{ fontSize: 14 }}>USDC</span></span></div>
          <div className="kv" style={{ borderTop: '1px solid var(--line)' }}>
            <span>Recipient</span><span className="mono" style={{ fontSize: 12 }}>{href ? <a href={href} target="_blank" rel="noreferrer">{o.recipient} ↗</a> : o.recipient}</span>
            <span>Priority</span><span>{priorityLabel(o.priority)}</span>
            <span>Repeats</span><span>{repeatLabel(o.interval)}</span>
            {o.status !== 3 && o.status !== 4 && <><span>{o.payments ? 'Next due' : 'Due'}</span><span className="mono" style={{ fontSize: 12 }}>{dateTime(o.dueAt)}</span></>}
            <span>Payments made</span><span className="mono" style={{ fontSize: 12 }}>{o.payments}</span>
            <span>Created</span><span className="mono" style={{ fontSize: 12 }}>{dateTime(o.createdAt)}</span>
            <span>Approved</span><span className="mono" style={{ fontSize: 12 }}>{dateTime(o.approvedAt)}</span>
            <span>{o.interval ? 'Last paid' : 'Paid'}</span><span className="mono" style={{ fontSize: 12 }}>{dateTime(payment?.time)}</span>
          </div>
          {o.status !== 1 && <div className="muted" style={{ padding: '14px 20px', borderTop: '1px solid var(--line)', fontSize: 12.5, lineHeight: 1.5 }}>Recipient and amount cannot be changed. To change them, cancel and create a new obligation.</div>}
        </div>
        <div className="col g12">
          <div className="card pad" style={{ gap: 8 }}>
            <span className={`eyebrow ${o.state === 'Deferred' ? 'amber' : ''}`}>{o.state}</span>
            <p style={{ fontSize: 14.5, lineHeight: 1.55 }}>{o.reason}</p>
            {o.state === 'Deferred' && <div className="row g8 wrap"><button type="button" className="btn primary sm" onClick={() => d.open({ kind: 'deposit' })}>Add funds</button><button type="button" className="btn ghost sm" onClick={() => d.open({ kind: 'reserve' })}>Review reserve</button></div>}
          </div>
          <div className="card" style={{ overflow: 'hidden' }}>
            <div className="card-head">Approval &amp; execution history</div>
            {history.length === 0 && <div className="list-row static muted">No events found in the indexed range.</div>}
            {history.map((a) => (
              <button key={a.key} type="button" className="list-row cols-act" onClick={() => d.showTx(a)}>
                <ActivityIcon item={a} />
                <span className="col g2"><span>{a.title}</span><span className="faint mono" style={{ fontSize: 11.5 }}>{dateTime(a.time)} · {short(a.tx)}</span></span>
                <Pill status={a.status} />
              </button>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
