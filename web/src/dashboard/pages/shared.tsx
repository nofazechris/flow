import type { EngineMode } from '../../engine/mini';
import { useDashboard, type Dashboard } from '../context';
import { dateTime } from '../format';
import { available, type Activity } from '../model';

export const lastPayment = (activity: Activity[]) => dateTime(activity.find((a) => a.kind === 'payment')?.time);

export function PauseButton() {
  const { vault, open } = useDashboard();
  return (
    <button type="button" className={`btn sm ${vault.paused ? 'primary' : ''}`} onClick={() => open({ kind: 'pause' })}>
      {vault.paused ? 'Resume automation' : 'Pause automation'}
    </button>
  );
}

export function AllocationBar() {
  const { vault } = useDashboard();
  const pct = (v: bigint) => (vault.balance ? Number((v * 10000n) / vault.balance) / 100 : 0);
  const avail = available(vault.balance, vault.reserve);
  const reserved = vault.balance - avail;
  const committed = vault.committed < avail ? vault.committed : avail;
  return (
    <div className="alloc" role="img" aria-label={`Reserve ${pct(reserved)} percent, committed ${pct(committed)} percent`}>
      <span style={{ width: `${pct(reserved)}%` }} />
      <span style={{ width: `${pct(committed)}%` }} />
      {vault.balance > 0n && <span />}
    </div>
  );
}

/** What the engine is doing, derived only from confirmed state (and unconfirmed Reactive requests). */
export function engineState({ deployed, vault, obligations, activity }: Dashboard): { mode: EngineMode; status: string; message: string } {
  if (!deployed) return { mode: 'idle', status: 'FLOW ENGINE STANDING BY', message: 'Your vault is not deployed yet. The engine starts working once it is.' };
  const executing = obligations.find((o) => o.state === 'Executing');
  const deferred = obligations.filter((o) => o.state === 'Deferred').length;
  const eligible = obligations.some((o) => o.state === 'Eligible');
  const latest = activity[0];
  const justDeposited = latest?.kind === 'deposit' && !!latest.time && Date.now() / 1000 - latest.time < 20;

  if (vault.paused) return { mode: 'paused', status: 'FLOW ENGINE PAUSED', message: 'Automation is paused. No obligations will be executed until you resume.' };
  if (executing) return { mode: 'executing', status: 'FLOW ENGINE EXECUTING', message: `Executing ${executing.name} — waiting for on-chain confirmation before marking it paid.` };
  if (justDeposited) return { mode: 'deposit', status: 'DEPOSIT RECEIVED', message: 'Deposit confirmed. Approved obligations are being evaluated against your reserve.' };
  if (vault.balance === 0n && obligations.length === 0) return { mode: 'idle', status: 'FLOW ENGINE ACTIVE', message: 'Your vault is empty. Deposit USDC to give FLOW something to protect.' };
  const active = 'FLOW ENGINE ACTIVE';
  if (eligible) return { mode: 'eligible', status: active, message: 'Your reserve is protected. Eligible obligations are ready for settlement.' };
  if (deferred) return { mode: 'deferred', status: active, message: `Your reserve is protected. ${deferred === 1 ? 'One obligation is' : `${deferred} obligations are`} waiting for sufficient available funds.` };
  const next = obligations.filter((o) => o.state === 'Scheduled').sort((a, b) => a.dueAt - b.dueAt)[0];
  if (next) return { mode: 'idle', status: active, message: `Your reserve is protected. Next up: ${next.name}, due ${dateTime(next.dueAt)}.` };
  return { mode: 'idle', status: active, message: 'Your reserve is protected. No approved obligations are outstanding.' };
}
