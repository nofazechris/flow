import { useTx, vaultActions } from '../actions';
import { contracts, reactiveExplorer } from '../config';
import { useDashboard } from '../context';
import { resultOf } from '../data';
import { short, usd } from '../format';
import { ActivityRow, Pill, TxProgress, Modal } from '../ui';
import { lastPayment, PauseButton } from './shared';

type StageState = 'done' | 'waiting' | 'none';
interface Stage { label: string; detail: string; state: StageState }

/**
 * The four observable stages of the latest automated run: what caused it (a vault event or Reactive's timer),
 * the evaluation, the request and the result. Nothing is shown as done without proof.
 */
function useLatestRun(): Stage[] {
  const { activity, reactive } = useDashboard();
  const request = reactive?.requests.at(-1);
  const deposit = activity.find((a) => a.kind === 'deposit');
  // A deposit newer than the latest request is the newer run, even though it led to no request (yet).
  const depositIsNewer = !!deposit && (!request || (deposit.time ?? 0) > request.time);
  if (!request && !deposit) {
    return [{ label: 'Deposit or due date', detail: 'Waiting for the first deposit', state: 'none' }];
  }
  const originTx = depositIsNewer ? deposit.tx : request!.originTx;
  const cause = activity.find((a) => a.tx === originTx);
  const evaluation = reactive?.evaluations.findLast((e) => e.originTx === originTx);
  const asked = depositIsNewer ? reactive?.requests.find((r) => r.originTx === originTx) : request;
  const result = asked ? resultOf(activity, asked) : undefined;
  return [
    cause
      ? { label: `${cause.title} on the vault`, detail: `${cause.amount === undefined ? '' : `${usd(cause.amount < 0n ? -cause.amount : cause.amount)} · `}${short(cause.tx)}`, state: 'done' }
      : { label: 'A payment fell due', detail: `Reactive timer · ${short(originTx)}`, state: 'done' },
    evaluation
      ? { label: 'Reactive Network evaluated your obligations', detail: `Reactive tx ${short(evaluation.reactiveTx)} · available ${usd(evaluation.available)} · ${evaluation.deferred} deferred`, state: 'done' }
      : { label: 'Reactive Network evaluates your obligations', detail: contracts.reactive ? 'No evaluation recorded yet' : 'Reactive is not connected on this network', state: contracts.reactive ? 'waiting' : 'none' },
    asked
      ? { label: 'Settlement requested', detail: `Obligation #${asked.id}`, state: 'done' }
      : evaluation
        ? { label: 'No settlement requested', detail: 'Nothing due fit above the reserve', state: 'done' }
        : { label: 'Settlement callback', detail: '—', state: 'none' },
    result?.kind === 'payment'
      ? { label: 'Payment confirmed by the vault', detail: `${result.title} · ${short(result.tx)}`, state: 'done' }
      : result
        ? { label: 'The vault refused the request', detail: `No funds moved · ${short(result.tx)}`, state: 'none' }
        : { label: 'Payment confirmed by the vault', detail: asked ? 'Waiting for the callback transaction' : 'No payment yet', state: asked ? 'waiting' : 'none' },
  ];
}

export default function Automation() {
  const d = useDashboard();
  const { vault, activity } = d;
  const stages = useLatestRun();
  const { tx, run, reset } = useTx();
  const open = d.obligations.filter((o) => o.status === 2).length;
  const errors = activity.filter((a) => a.kind === 'failed').length;
  const runs = activity.filter((a) => a.kind === 'payment' || a.kind === 'failed' || a.kind === 'automation').slice(0, 6);
  const policy = [
    ['Reserve protection', `${usd(vault.reserve)} minimum protected reserve`],
    ['Execution priority', 'Highest priority obligation that fits goes first'],
    ['Tie-breaking', 'Older approved obligations first'],
    ['Partial payments', 'Disabled — an obligation is paid in full or waits'],
    ['Repeating payments', 'Paid each period once due and affordable; every period stays owed'],
    ['Authorisation', 'Only approved obligations may be executed'],
  ];

  return (
    <section className="col g20">
      <div className="head">
        <div className="col g8">
          <div className="row g10"><h2 className="title">Automation</h2><Pill status={!d.deployed ? 'Pending' : vault.paused ? 'Paused' : 'Active'} /></div>
          <p className="muted" style={{ maxWidth: 620 }}>FLOW listens for vault events and due dates through Reactive Network and executes approved obligations when your rules allow. Pausing stops automated execution only — your funds stay fully accessible.</p>
        </div>
        <PauseButton />
      </div>
      {d.deployed && !contracts.reactive && <div className="note warn">Reactive Network is not connected to this vault, so nothing runs automatically.</div>}
      <div className="strip">
        <div><span className="eyebrow">Reserve policy</span><span className="mono" style={{ fontSize: 20 }}>{usd(vault.reserve)} min</span></div>
        <div><span className="eyebrow">Active approved</span><span className="mono" style={{ fontSize: 20 }}>{open}</span></div>
        <div><span className="eyebrow">Last payment</span><span className="mono" style={{ fontSize: 13 }}>{lastPayment(activity)}</span></div>
        <div><span className="eyebrow">Rejected requests</span><span className={`mono ${errors ? 'red' : ''}`} style={{ fontSize: 20 }}>{errors}</span></div>
      </div>
      <div className="grid grid-2">
        <div className="card">
          <div className="col g4" style={{ padding: '18px 20px', borderBottom: '1px solid var(--line)' }}><strong style={{ fontWeight: 500, fontSize: 15 }}>Execution timeline</strong><span className="muted mono" style={{ fontSize: 12.5 }}>Latest run</span></div>
          <ol className="timeline">
            {stages.map((s, i) => (
              <li key={s.label}>
                <span className="mark"><span className={`node ${s.state === 'done' ? 'done-node' : s.state === 'waiting' ? 'wait-node' : ''}`}>{s.state === 'done' ? '✓' : i + 1}</span>{i < stages.length - 1 && <span className="rail" />}</span>
                <div className="col g4" style={{ paddingBottom: 16 }}><span className={s.state === 'none' ? 'muted' : ''}>{s.label}</span><span className="mono muted" style={{ fontSize: 12, overflowWrap: 'anywhere' }}>{s.detail}</span></div>
              </li>
            ))}
          </ol>
          <div className="faint" style={{ padding: '12px 20px', borderTop: '1px solid var(--line)', fontSize: 12, lineHeight: 1.5 }}>
            A submitted callback is not a payment. Obligations are marked Paid only after the vault confirms the transfer on-chain.
            {contracts.reactive && <> <a className="green" href={reactiveExplorer} target="_blank" rel="noreferrer">Reactscan ↗</a></>}
          </div>
        </div>
        <div className="col g12">
          <div className="card">
            <div className="card-head">Execution policy</div>
            {policy.map(([name, text]) => (
              <div key={name} className="row between g12" style={{ padding: '12px 20px', borderTop: '1px solid var(--line-soft)' }}>
                <span className="col g2"><span>{name}</span><span className="muted" style={{ fontSize: 12.5 }}>{text}</span></span>
                <span className="pill active">Contract</span>
              </div>
            ))}
          </div>
          <div className="card" style={{ overflow: 'hidden' }}>
            <div className="card-head">Recent executions &amp; controls<button type="button" className="link" onClick={() => d.go('activity')}>History →</button></div>
            {runs.length === 0 && <div className="list-row static muted">Nothing has executed yet.</div>}
            {runs.map((a) => <ActivityRow key={a.key} item={a} onOpen={d.showTx} />)}
            <div className="row between g12 wrap" style={{ padding: '14px 18px', borderTop: '1px solid var(--line)' }}>
              <span className="muted" style={{ fontSize: 12.5 }}>Missed an update? Ask FLOW to check again.</span>
              <button type="button" className="btn sm" onClick={() => run(vaultActions.requestEvaluation)} disabled={!d.deployed} title={d.deployed ? undefined : 'Available once your vault is deployed'}>Request re-evaluation</button>
            </div>
          </div>
        </div>
      </div>
      {tx.phase !== 'idle' && <Modal title="Transaction" onClose={reset}><TxProgress tx={tx} onClose={reset} onRetry={reset} success="Confirmed" /></Modal>}
    </section>
  );
}
