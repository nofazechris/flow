// Domain types and the pure rules that turn on-chain state into what the dashboard shows.
import type { Address, Hex } from 'viem';
import { dateTime, usd } from './format';

export const ChainStatus = { None: 0, Created: 1, Approved: 2, Paid: 3, Cancelled: 4 } as const;

export type Status = 'Awaiting approval' | 'Approved' | 'Scheduled' | 'Eligible' | 'Executing' | 'Deferred' | 'Paid' | 'Cancelled';
export type Priority = 'High' | 'Medium' | 'Low';

/** Contract priorities run 1 (highest) to 5. The interface offers three of them. */
export const priorityLabel = (p: number): Priority => (p <= 1 ? 'High' : p === 2 ? 'Medium' : 'Low');
export const priorityValue: Record<Priority, number> = { High: 1, Medium: 2, Low: 3 };

export interface ChainObligation {
  id: bigint;
  recipient: Address;
  amount: bigint;
  approvalSeq: bigint;
  priority: number;
  status: number;
  createdAt: number;
  approvedAt: number;
  /** Seconds between payments; 0 pays once. */
  interval: number;
  /** Earliest time of the next payment. */
  dueAt: number;
  /** How many payments have been made. */
  payments: number;
  name: string;
}

/** One account's view of the shared vault. */
export interface VaultSnapshot {
  block: bigint;
  balance: bigint;
  reserve: bigint;
  committed: bigint;
  withdrawable: bigint;
  paused: boolean;
  controller: Address;
  nextEligible: bigint;
  obligations: ChainObligation[];
}

/** What the dashboard shows while no vault contract exists: nothing held, nothing owed. */
export const NO_VAULT: VaultSnapshot = {
  block: 0n, balance: 0n, reserve: 0n, committed: 0n, withdrawable: 0n, paused: false,
  controller: '0x0000000000000000000000000000000000000000', nextEligible: 0n, obligations: [],
};

/** Repeat periods offered when creating an obligation. The contract accepts any period of 5 minutes or more. */
export const REPEATS = [
  { label: 'One time', seconds: 0 },
  { label: 'Every 5 minutes (for testing)', seconds: 300 },
  { label: 'Daily', seconds: 86_400 },
  { label: 'Weekly', seconds: 604_800 },
  { label: 'Every 30 days', seconds: 2_592_000 },
] as const;

export function repeatLabel(seconds: number): string {
  if (!seconds) return 'One time';
  if (seconds === 300) return 'Every 5 minutes';
  const known = REPEATS.find((r) => r.seconds === seconds);
  if (known) return known.label;
  if (seconds % 86_400 === 0) return `Every ${seconds / 86_400} days`;
  if (seconds % 3600 === 0) return `Every ${seconds / 3600} hours`;
  return `Every ${Math.round(seconds / 60)} minutes`;
}

export interface Obligation extends ChainObligation {
  state: Status;
  reason: string;
  /** Short line shown under the name in lists. */
  note: string;
}

export const available = (balance: bigint, reserve: bigint) => (balance > reserve ? balance - reserve : 0n);

export const byExecutionOrder = (a: ChainObligation, b: ChainObligation) =>
  a.priority - b.priority || (a.approvalSeq < b.approvalSeq ? -1 : a.approvalSeq > b.approvalSeq ? 1 : 0);

/**
 * Mirrors FlowVault: walk approved obligations that are due in priority order, paying whatever still fits above
 * the reserve and deferring what does not. `requested` holds ids with an unconfirmed Reactive request.
 */
export function deriveObligations(
  v: Pick<VaultSnapshot, 'balance' | 'reserve' | 'paused' | 'obligations'>,
  requested: ReadonlySet<bigint> = new Set(),
  now: number = Date.now() / 1000,
): Obligation[] {
  let remaining = available(v.balance, v.reserve);
  const queue = new Map<bigint, Pick<Obligation, 'state' | 'reason' | 'note'>>();
  let ahead: ChainObligation | undefined;

  for (const o of v.obligations.filter((x) => x.status === ChainStatus.Approved).sort(byExecutionOrder)) {
    if (v.paused) {
      queue.set(o.id, { state: 'Approved', reason: 'Automation is paused. It will be evaluated again when you resume.', note: 'automation paused' });
    } else if (o.dueAt > now) {
      queue.set(o.id, {
        state: 'Scheduled',
        reason: `${o.payments ? 'Next payment' : 'First payment'} is due ${dateTime(o.dueAt)}. Reactive's timer requests it then, within about two minutes, if your reserve stays intact.`,
        note: o.payments ? `paid ${o.payments === 1 ? 'once' : `${o.payments} times`} · next ${dateTime(o.dueAt)}` : `due ${dateTime(o.dueAt)}`,
      });
    } else if (o.amount <= remaining) {
      remaining -= o.amount;
      ahead = o;
      queue.set(o.id, requested.has(o.id)
        ? { state: 'Executing', reason: 'Callback requested — waiting for on-chain confirmation.', note: 'awaiting confirmation' }
        : { state: 'Eligible', reason: 'Fits within available capital — settles on the next evaluation.', note: 'fits available capital' });
    } else {
      const short = o.amount - remaining;
      const behind = ahead && o.amount <= available(v.balance, v.reserve);
      queue.set(o.id, behind
        ? { state: 'Deferred', reason: `After higher-priority payments, ${usd(short)} more is needed to keep the ${usd(v.reserve)} reserve intact.`, note: `queued behind ${ahead!.name}` }
        : { state: 'Deferred', reason: `Needs ${usd(short)} more available capital. Paying now would breach the ${usd(v.reserve)} reserve.`, note: `needs ${usd(short)} more` });
    }
  }

  return v.obligations.map((o): Obligation => {
    switch (o.status) {
      case ChainStatus.Created:
        return { ...o, state: 'Awaiting approval', reason: 'Not authorised for payment until you approve it.', note: 'needs your approval' };
      case ChainStatus.Paid:
        return { ...o, state: 'Paid', reason: 'Settled by the vault. The transfer is confirmed on-chain.', note: 'settled' };
      case ChainStatus.Cancelled:
        return { ...o, state: 'Cancelled', reason: 'Cancelled — it will never be executed.', note: 'cancelled' };
      default:
        return { ...o, ...queue.get(o.id)! };
    }
  });
}

export type ActivityKind =
  | 'deposit' | 'withdrawal' | 'reserve' | 'created' | 'approved' | 'cancelled' | 'payment' | 'automation' | 'failed';

export interface Activity {
  key: string;
  kind: ActivityKind;
  event: string;
  title: string;
  desc: string;
  amount?: bigint;
  status: 'Confirmed' | 'Rejected';
  tx: Hex;
  block: bigint;
  logIndex: number;
  time?: number;
  obligationId?: bigint;
}

/** One decision recorded by FlowReactive on the Reactive Network. */
export interface Evaluation {
  originTx: Hex;
  reactiveTx: Hex;
  selectedId: bigint;
  available: bigint;
  deferred: bigint;
  block: bigint;
}

export const KIND_ICON: Record<ActivityKind, string> = {
  deposit: '↓', payment: '↗', withdrawal: '↑', created: '+', approved: '✓', reserve: '◇', automation: '◎', failed: '!', cancelled: '×',
};
export const KIND_LABEL: Record<ActivityKind, string> = {
  deposit: 'Deposit', payment: 'Payment', withdrawal: 'Withdrawal', created: 'Obligation', approved: 'Approval',
  reserve: 'Reserve', automation: 'Automation', failed: 'Rejected', cancelled: 'Cancellation',
};
