import { usd } from '../format';
import { useDashboard } from '../context';
import { available, byExecutionOrder, priorityLabel } from '../model';
import { ActivityRow, EngineView, Pill } from '../ui';
import { AllocationBar, engineState, lastPayment, PauseButton } from './shared';

export default function Overview() {
  const d = useDashboard();
  const { vault, obligations, activity } = d;
  const avail = available(vault.balance, vault.reserve);
  const open = obligations.filter((o) => o.status === 2);
  const eligible = open.filter((o) => o.state === 'Eligible' || o.state === 'Executing');
  const deferred = open.filter((o) => o.state === 'Deferred');
  const sum = (list: typeof open) => list.reduce((t, o) => t + o.amount, 0n);
  const engine = engineState(d);
  const upcoming = obligations
    .filter((o) => o.state !== 'Cancelled')
    .sort((a, b) => Number(a.state === 'Paid') - Number(b.state === 'Paid') || byExecutionOrder(a, b))
    .slice(0, 5);
  const errors = activity.filter((a) => a.kind === 'failed').length;
  const committed = vault.committed < avail ? vault.committed : avail;
  const hour = new Date().getHours();
  const isEmpty = vault.balance === 0n && obligations.length === 0;

  return (
    <section className="col g20">
      <div className="head">
        <div className="col g6">
          <span className="eyebrow faint">{new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}{d.deployed && ` · block #${vault.block.toLocaleString('en-US')}`}</span>
          <h2 className="title" style={{ fontSize: 'clamp(26px,3vw,34px)' }}>{hour < 12 ? 'Good morning.' : hour < 18 ? 'Good afternoon.' : 'Good evening.'}</h2>
          <p className="muted">Here&apos;s the current state of your cashflow.</p>
        </div>
        <div className="row g10 wrap">
          <button type="button" className="btn" onClick={() => d.open({ kind: 'create' })}>+ Create obligation</button>
          <button type="button" className="btn primary" onClick={() => d.open({ kind: 'deposit' })}>↓ Add funds</button>
        </div>
      </div>

      <div className="grid grid-kpi">
        <div className="card pad"><span className="eyebrow">Total vault balance</span><span className="big">{usd(vault.balance)}</span><span className="muted" style={{ fontSize: 12 }}>USDC held by the vault</span></div>
        <div className="card pad"><span className="eyebrow"><span className="swatch" style={{ background: 'var(--green-deep)' }} />Protected reserve</span><span className="big green">{usd(vault.reserve)}</span><span className="muted" style={{ fontSize: 12 }}>Never used for automated settlement</span></div>
        <div className="card pad"><span className="eyebrow"><span className="swatch" style={{ background: 'var(--green)' }} />Available capital</span><span className="big">{usd(avail)}</span><span className="muted" style={{ fontSize: 12 }}>Balance − protected reserve</span></div>
        <div className="card pad"><span className="eyebrow"><span className="swatch" style={{ border: '1px dashed var(--amber)' }} />Outstanding obligations</span><span className="big">{usd(vault.committed)}</span><span className="muted" style={{ fontSize: 12 }}>{open.length} approved · {usd(sum(eligible))} eligible · {deferred.length} deferred</span></div>
      </div>

      <div className="grid grid-2 stretch">
        <div className="card engine">
          <EngineView mode={engine.mode} />
          <div className="row between g12" style={{ position: 'relative', padding: '16px 18px', pointerEvents: 'none' }}>
            <span className="row g8 mono" style={{ fontSize: 11, letterSpacing: '.14em' }}><span className={`engine-dot ${vault.paused ? 'paused' : ''}`} />{engine.status}</span>
            <span className="mono faint" style={{ fontSize: 10.5, letterSpacing: '.08em' }}>{d.deployed ? 'LIVE · ON-CHAIN STATE' : 'NO VAULT YET'}</span>
          </div>
          <div className="engine-foot">
            <p style={{ fontSize: 14.5, lineHeight: 1.5, maxWidth: 460 }}>{engine.message}</p>
            <div className="row g16 wrap muted" style={{ fontSize: 12 }}>
              <span className="row g6"><span className="swatch" style={{ border: '1px solid var(--text)' }} />Obligations</span>
              <span className="row g6"><span className="swatch" style={{ background: 'var(--green-deep)' }} />Protected reserve</span>
              <span className="row g6"><span className="swatch" style={{ background: 'var(--green)' }} />Available capital</span>
            </div>
          </div>
        </div>
        <div className="col g12">
          <div className="card pad" style={{ gap: 14 }}>
            <div className="row between"><strong style={{ fontWeight: 500 }}>Cashflow allocation</strong><button type="button" className="link" onClick={() => d.go('vault')}>Vault →</button></div>
            <AllocationBar />
            <div className="col g8" style={{ fontSize: 13 }}>
              <span className="muted"><span className="mono" style={{ color: 'var(--text)' }}>{usd(vault.reserve < vault.balance ? vault.reserve : vault.balance)}</span> is held by the reserve and cannot be used for automated settlement</span>
              <span className="muted"><span className="mono" style={{ color: 'var(--text)' }}>{usd(committed)}</span> of available capital is committed to approved obligations</span>
              <span className="muted"><span className="mono" style={{ color: 'var(--text)' }}>{usd(avail - committed)}</span> is uncommitted</span>
            </div>
          </div>
          <div className="card pad grow">
            <div className="row between g10"><strong style={{ fontWeight: 500 }}>Automation</strong><Pill status={!d.deployed ? 'Pending' : vault.paused ? 'Paused' : 'Active'} /></div>
            <div className="kv" style={{ padding: 0, fontSize: 13 }}>
              <span>Approved obligations</span><span className="mono">{open.length}</span>
              <span>Last payment</span><span className="mono">{lastPayment(activity)}</span>
              <span>Rejected requests</span><span className={`mono ${errors ? 'red' : ''}`}>{errors}</span>
            </div>
            <div className="row g8 wrap" style={{ marginTop: 'auto' }}><PauseButton /><button type="button" className="btn ghost sm" onClick={() => d.go('automation')}>Execution timeline →</button></div>
          </div>
        </div>
      </div>

      {/* A new vault has nothing to list yet; "Add funds" and "Create obligation" are already at the top. */}
      {!isEmpty && (
        <div className="grid grid-2">
          <div className="card" style={{ overflow: 'hidden' }}>
            <div className="card-head">Upcoming obligations<button type="button" className="link" onClick={() => d.go('obligations')}>View all obligations →</button></div>
            {upcoming.length === 0 && <div className="list-row static muted">No obligations yet.</div>}
            {upcoming.map((o) => (
              <button key={String(o.id)} type="button" className="list-row cols-upcoming" onClick={() => d.go(`obligations/${o.id}`)}>
                <span className="col g2"><span>{o.name} <span className="faint mono" style={{ fontSize: 10.5 }}>{priorityLabel(o.priority)}</span></span><span className={`ellipsis ${o.state === 'Deferred' ? 'amber' : 'muted'}`} style={{ fontSize: 12 }}>{o.note}</span></span>
                <span className="mono">{usd(o.amount)}</span>
                <span className="opt2"><Pill status={o.state} /></span>
              </button>
            ))}
          </div>
          <div className="card" style={{ overflow: 'hidden' }}>
            <div className="card-head">Recent activity<button type="button" className="link" onClick={() => d.go('activity')}>All activity →</button></div>
            {d.activityError && <div className="list-row static red">Activity could not be loaded. Balances above are still read from the vault.</div>}
            {!d.activityError && activity.length === 0 && <div className="list-row static muted">No events yet.</div>}
            {activity.slice(0, 5).map((a) => <ActivityRow key={a.key} item={a} onOpen={d.showTx} />)}
          </div>
        </div>
      )}
    </section>
  );
}
