import { useState } from 'react';
import { contracts, explorerTx, networkName, reactiveExplorer } from '../config';
import { useDashboard } from '../context';
import { requestFor } from '../data';
import { dateTime, short } from '../format';
import { KIND_LABEL, type Activity as Item, type ActivityKind } from '../model';
import { ActivityIcon, activityAmount, Empty, Modal, Pill } from '../ui';

const FILTERS: Record<string, readonly ActivityKind[] | null> = {
  All: null, Deposits: ['deposit'], Payments: ['payment'], Withdrawals: ['withdrawal'],
  Obligations: ['created', 'approved', 'cancelled'], Reserve: ['reserve'], Automation: ['automation', 'failed'],
};

export default function Activity({ search, onSearch }: { search: string; onSearch: (s: string) => void }) {
  const d = useDashboard();
  const [filter, setFilter] = useState('All');
  const q = search.trim().toLowerCase();
  const rows = d.activity
    .filter((a) => !FILTERS[filter] || FILTERS[filter]!.includes(a.kind))
    .filter((a) => !q || `${a.title} ${a.desc} ${a.tx}`.toLowerCase().includes(q));
  return (
    <section className="col g20">
      <div className="col g6"><h2 className="title">Activity</h2><p className="muted">Every financial action on your account, read from the vault&apos;s on-chain events.</p></div>
      <div className="row between wrap g10">
        <div className="chips">{Object.keys(FILTERS).map((f) => <button key={f} type="button" className="chip" aria-pressed={filter === f} onClick={() => setFilter(f)}>{f}</button>)}</div>
        <label className="search"><input value={search} onChange={(e) => onSearch(e.target.value)} placeholder="Search events or tx hash" aria-label="Search activity" /></label>
      </div>
      {d.activityError ? (
        <Empty eyebrow="Error" title="We couldn't load your activity.">The RPC endpoint didn&apos;t respond. Your funds are unaffected — every transaction is still verifiable on the block explorer. Retrying automatically.</Empty>
      ) : rows.length === 0 ? (
        <Empty eyebrow="No activity" title="Nothing matches yet.">Deposits, approvals and payments appear here as they confirm.</Empty>
      ) : (
        <div className="card" style={{ overflow: 'hidden' }}>
          <div className="list-row thead cols-activity"><span className="opt">Event</span><span>Description</span><span className="opt2" style={{ textAlign: 'right' }}>Amount</span><span className="opt">Date &amp; time</span><span>Status</span><span className="opt">Tx</span></div>
          {rows.map((a) => (
            <button key={a.key} type="button" className="list-row cols-activity" onClick={() => d.showTx(a)}>
              <span className="opt row g10"><ActivityIcon item={a} /><span className="ellipsis">{KIND_LABEL[a.kind]}</span></span>
              <span className="col g2"><span>{a.title}</span><span className="muted ellipsis" style={{ fontSize: 12 }}>{a.desc}</span></span>
              <span className={`opt2 mono ${a.kind === 'deposit' ? 'green' : ''}`} style={{ textAlign: 'right' }}>{activityAmount(a)}</span>
              <span className="opt mono muted" style={{ fontSize: 12 }}>{dateTime(a.time)}</span>
              <span><Pill status={a.status} /></span>
              <span className="opt mono green" style={{ fontSize: 12 }}>{short(a.tx)}</span>
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

export function TransactionDrawer({ item, onClose }: { item: Item; onClose: () => void }) {
  const d = useDashboard();
  const href = explorerTx(item.tx);
  // Automated settlement provenance, linked through FlowReactive's SettlementRequested event.
  const request = item.kind === 'payment' ? requestFor(d.reactive?.requests ?? [], item) : undefined;
  // A cause that is not one of this account's vault events came from Reactive's timer: the payment fell due.
  const fromVault = !!request && d.activity.some((a) => a.tx === request.originTx);
  const steps = request
    ? [[fromVault ? 'Origin event on the vault' : 'Reactive timer · the payment fell due', request.originTx], ['Reactive Network · settlement requested', request.reactiveTx], ['Vault execution · validated & settled', item.tx]]
    : null;
  return (
    <Modal variant="drawer" title={item.title} onClose={onClose}>
      <div className="col g6" style={{ padding: '18px 22px', borderBottom: '1px solid var(--line)' }}>
        <div><Pill status={item.status} /></div>
        <span className="mono" style={{ fontSize: 28 }}>{activityAmount(item)}</span>
        <span className="muted">{item.desc}</span>
      </div>
      <div className="kv" style={{ padding: '18px 22px', fontSize: 13 }}>
        <span>Transaction</span><span className="mono" style={{ fontSize: 12 }}>{item.tx}</span>
        <span>Network</span><span>{networkName}</span>
        <span>Vault</span><span className="mono">{short(contracts.vault!)}</span>
        <span>Block</span><span className="mono">{item.block.toLocaleString('en-US')}</span>
        <span>Timestamp</span><span className="mono">{dateTime(item.time)}</span>
        <span>Event</span><span className="mono" style={{ fontSize: 12 }}>{item.event}</span>
      </div>
      {item.obligationId !== undefined && <button type="button" className="btn" style={{ margin: '0 22px 18px' }} onClick={() => { onClose(); d.go(`obligations/${item.obligationId}`); }}>Open obligation →</button>}
      {steps && (
        <div className="note" style={{ margin: '0 22px 18px' }}>
          <span className="eyebrow green" style={{ marginBottom: 10 }}>Automated settlement · provenance</span>
          {steps.map(([label, hash]) => (<div key={label} className="col g2" style={{ paddingBottom: 10 }}><span style={{ color: 'var(--text)' }}>{label}</span><span className="mono" style={{ fontSize: 11.5, overflowWrap: 'anywhere' }}>{hash}</span></div>))}
          <a className="green" href={reactiveExplorer} target="_blank" rel="noreferrer">Verify on Reactscan ↗</a>
        </div>
      )}
      <div style={{ marginTop: 'auto', padding: '16px 22px', borderTop: '1px solid var(--line)' }}>
        {href ? <a className="btn" style={{ width: '100%' }} href={href} target="_blank" rel="noreferrer">View on BaseScan ↗</a> : <span className="faint" style={{ fontSize: 12.5 }}>There is no public explorer for this network.</span>}
      </div>
    </Modal>
  );
}
