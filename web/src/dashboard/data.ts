// Reads from the chains. The vault contract is the source of truth for every money value shown.
import { useQuery } from '@tanstack/react-query';
import { erc20Abi, parseEventLogs, toHex, type Address, type Hex } from 'viem';
import { controllerEventsAbi, reactiveAbi, vaultAbi } from './abi';
import { publicClient, reactiveClient } from './chain';
import { contracts, deployBlock, reactiveDeployBlock } from './config';
import { dateTime, decodeRef, short, usd } from './format';
import type { Activity, Evaluation, VaultSnapshot } from './model';

const POLL_MS = 4000;
/** Public RPC endpoints limit the block range of a single log query: these stay inside each one's limit. */
const BASE_LOG_RANGE = 40_000n;
const REACTIVE_LOG_RANGE = 10_000n;
/** Re-read this many recent blocks each time so a short reorganisation cannot leave stale entries behind. */
const CONFIRMED_DEPTH = 5n;

/** Splits `from`…`to` into ranges an endpoint accepts and fetches a few at a time, keeping block order. */
async function inRanges<T>(from: bigint, to: bigint, size: bigint, fetch: (from: bigint, to: bigint) => Promise<T[]>): Promise<T[]> {
  const ranges: [bigint, bigint][] = [];
  for (let start = from; start <= to; start += size) ranges.push([start, start + size - 1n < to ? start + size - 1n : to]);
  const results: T[] = [];
  for (let i = 0; i < ranges.length; i += 4) {
    const batch = await Promise.all(ranges.slice(i, i + 4).map(([a, b]) => fetch(a, b)));
    results.push(...batch.flat());
  }
  return results;
}

const sameAddress = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

async function readSnapshot(account: Address): Promise<VaultSnapshot> {
  const address = contracts.vault!;
  const block = await publicClient.getBlockNumber({ cacheTime: 0 });
  const at = { address, abi: vaultAbi, blockNumber: block } as const;
  const mine = { ...at, args: [account] } as const;
  // Every value is read at the same block so the figures always add up.
  const [balance, reserve, committed, withdrawable, paused, controller, nextEligible, ids] = await Promise.all([
    publicClient.readContract({ ...mine, functionName: 'balanceOf' }),
    publicClient.readContract({ ...mine, functionName: 'protectedReserve' }),
    publicClient.readContract({ ...mine, functionName: 'totalCommitted' }),
    publicClient.readContract({ ...mine, functionName: 'withdrawableBalance' }),
    publicClient.readContract({ ...mine, functionName: 'automationPaused' }),
    publicClient.readContract({ ...at, functionName: 'callbackController' }),
    publicClient.readContract({ ...mine, functionName: 'nextEligible' }),
    publicClient.readContract({ ...mine, functionName: 'obligationIds' }),
  ]);
  const obligations = await Promise.all(
    ids.map(async (id) => {
      const o = await publicClient.readContract({ ...at, functionName: 'getObligation', args: [id] });
      return {
        id, recipient: o.recipient, amount: o.amount, approvalSeq: o.approvalSeq, priority: o.priority,
        status: o.status, createdAt: Number(o.createdAt), approvedAt: Number(o.approvedAt),
        interval: Number(o.interval), dueAt: Number(o.dueAt), payments: o.payments,
        name: decodeRef(o.ref) || `Obligation ${id}`,
      };
    }),
  );
  return { block, balance, reserve, committed, withdrawable, paused, controller, nextEligible, obligations };
}

export const useVault = (account: Address) =>
  useQuery({ queryKey: ['vault', account], queryFn: () => readSnapshot(account), enabled: !!contracts.vault, refetchInterval: POLL_MS, retry: 1 });

export const useWalletUsdc = (account: Address | undefined) =>
  useQuery({
    queryKey: ['wallet-usdc', account],
    enabled: !!account && !!contracts.usdc,
    refetchInterval: POLL_MS,
    queryFn: () => publicClient.readContract({ address: contracts.usdc!, abi: erc20Abi, functionName: 'balanceOf', args: [account!] }),
  });

/** The wallet's ETH on the vault's network, which pays transaction fees. */
export const useWalletEth = (account: Address) =>
  useQuery({
    queryKey: ['wallet-eth', account],
    refetchInterval: POLL_MS,
    queryFn: () => publicClient.getBalance({ address: account }),
  });

// ---------------------------------------------------------------- activity (Base)

const baseEvents = [...vaultAbi.filter((x) => x.type === 'event'), ...controllerEventsAbi] as const;
const blockTimes = new Map<bigint, number>();
const activityCaches = new Map<Address, { next: bigint; items: Activity[] }>();

/** This account's history. The vault is shared, so every log is read and the account's own are kept. */
async function readActivity(account: Address): Promise<Activity[]> {
  const latest = await publicClient.getBlockNumber({ cacheTime: 0 });
  let cache = activityCaches.get(account);
  if (cache && latest < cache.next) cache = undefined; // the chain was reset
  const start = cache?.next ?? (deployBlock > 0n ? deployBlock : latest > BASE_LOG_RANGE ? latest - BASE_LOG_RANGE : 0n);
  const addresses = [contracts.vault!, ...(contracts.controller ? [contracts.controller] : [])];
  const raw = await inRanges(start, latest, BASE_LOG_RANGE, (fromBlock, toBlock) => publicClient.getLogs({ address: addresses, fromBlock, toBlock }));
  const previous = (cache?.items ?? []).filter((a) => a.block < start);

  const names = new Map<bigint, string>();
  const myIds = new Set<bigint>();
  for (const a of previous) {
    if (a.obligationId === undefined) continue;
    myIds.add(a.obligationId);
    if (a.kind === 'created') names.set(a.obligationId, a.title.replace(/ created$/, ''));
  }

  // Controller logs name only an obligation, so they are kept when the id is one of this account's.
  const logs = parseEventLogs({ abi: baseEvents, logs: raw }).filter((l) => {
    if (l.eventName === 'SettlementRejected') return true;
    if (!('account' in l.args) || !sameAddress(l.args.account, account)) return false;
    if ('id' in l.args) myIds.add(l.args.id);
    return true;
  }).filter((l) => l.eventName !== 'SettlementRejected' || myIds.has(l.args.id));

  const missing = [...new Set(logs.map((l) => l.blockNumber!))].filter((b) => !blockTimes.has(b));
  await Promise.all(missing.map(async (b) => blockTimes.set(b, Number((await publicClient.getBlock({ blockNumber: b })).timestamp))));

  const fresh: Activity[] = [];
  for (const l of logs) {
    const base = {
      key: `${l.transactionHash}-${l.logIndex}`, tx: l.transactionHash!, block: l.blockNumber!, logIndex: l.logIndex!,
      time: blockTimes.get(l.blockNumber!), status: 'Confirmed' as const, event: l.eventName as string,
    };
    const named = (id: bigint) => names.get(id) ?? `Obligation #${id}`;
    switch (l.eventName) {
      case 'Deposited': {
        const from = sameAddress(l.args.from, account) ? '' : `From ${short(l.args.from)} · `;
        fresh.push({ ...base, kind: 'deposit', title: 'Deposit received', desc: `${from}Vault balance ${usd(l.args.balance)}`, amount: l.args.amount });
        break;
      }
      case 'Withdrawn':
        fresh.push({ ...base, kind: 'withdrawal', title: 'Withdrawal', desc: `Vault balance ${usd(l.args.balance)}`, amount: -l.args.amount });
        break;
      case 'ReserveUpdated':
        fresh.push({ ...base, kind: 'reserve', title: `Reserve set to ${usd(l.args.reserve)}`, desc: 'Protected reserve changed', amount: l.args.reserve });
        break;
      case 'ObligationCreated': {
        const name = decodeRef(l.args.ref) || `Obligation #${l.args.id}`;
        names.set(l.args.id, name);
        fresh.push({ ...base, kind: 'created', title: `${name} created`, desc: 'Needs approval before it can be paid', amount: l.args.amount, obligationId: l.args.id });
        break;
      }
      case 'ObligationApproved':
        fresh.push({ ...base, kind: 'approved', title: `${named(l.args.id)} approved`, desc: l.args.dueAt ? `Due ${dateTime(Number(l.args.dueAt))}` : 'Authorised for automated settlement', amount: l.args.amount, obligationId: l.args.id });
        break;
      case 'ObligationCancelled':
        fresh.push({ ...base, kind: 'cancelled', title: `${named(l.args.id)} cancelled`, desc: 'It will not be paid again', obligationId: l.args.id });
        break;
      case 'PaymentExecuted': {
        const next = l.args.nextDue ? ` · next due ${dateTime(Number(l.args.nextDue))}` : '';
        fresh.push({ ...base, kind: 'payment', title: `${named(l.args.id)} paid`, desc: `Vault balance ${usd(l.args.balance)}${next}`, amount: -l.args.amount, obligationId: l.args.id });
        break;
      }
      case 'AutomationPaused':
        fresh.push({ ...base, kind: 'automation', title: l.args.paused ? 'Automation paused' : 'Automation resumed', desc: 'Set by you' });
        break;
      case 'EvaluationRequested':
        fresh.push({ ...base, kind: 'automation', title: 'Re-evaluation requested', desc: 'You asked FLOW to check your obligations again' });
        break;
      case 'SettlementRejected':
        fresh.push({ ...base, kind: 'failed', status: 'Rejected', title: `Settlement rejected · ${named(l.args.id)}`, desc: 'The vault refused the request; no funds moved', obligationId: l.args.id });
        break;
      default:
        break;
    }
  }

  const items = [...previous, ...fresh].sort((a, b) => (a.block === b.block ? b.logIndex - a.logIndex : a.block > b.block ? -1 : 1));
  const next = latest > CONFIRMED_DEPTH ? latest - CONFIRMED_DEPTH : 0n;
  activityCaches.set(account, { next: next > start ? next : start, items });
  return items;
}

export const useActivity = (account: Address) =>
  useQuery({ queryKey: ['activity', account], queryFn: () => readActivity(account), enabled: !!contracts.vault, refetchInterval: POLL_MS, retry: 1 });

// ---------------------------------------------------------------- evaluations (Reactive)

export interface SettlementRequest {
  id: bigint;
  /** The vault transaction, or the Reactive timer transaction, that caused the request. */
  originTx: Hex;
  reactiveTx: Hex;
  block: bigint;
  /** Time of the Reactive block. */
  time: number;
}

export interface ReactiveState {
  evaluations: Evaluation[];
  /** Oldest first. */
  requests: SettlementRequest[];
  /** The obligation Reactive is currently waiting to see paid; 0 if none. */
  inFlightId: bigint;
}

const reactiveTimes = new Map<bigint, number>();
const reactiveCaches = new Map<Address, { next: bigint; evaluations: Evaluation[]; requests: SettlementRequest[] }>();

async function readReactive(account: Address): Promise<ReactiveState> {
  const latest = await reactiveClient.getBlockNumber({ cacheTime: 0 });
  const cache = reactiveCaches.get(account);
  const start = cache?.next ?? (reactiveDeployBlock > 0n ? reactiveDeployBlock : latest > REACTIVE_LOG_RANGE ? latest - REACTIVE_LOG_RANGE : 0n);
  const [raw, state] = await Promise.all([
    inRanges(start, latest, REACTIVE_LOG_RANGE, (fromBlock, toBlock) => reactiveClient.getLogs({ address: contracts.reactive!, fromBlock, toBlock })),
    reactiveClient.readContract({ address: contracts.reactive!, abi: reactiveAbi, functionName: 'accountState', args: [account] }),
  ]);
  const older = <T extends { block: bigint }>(list: T[] | undefined) => (list ?? []).filter((x) => x.block < start);
  const evaluations = older(cache?.evaluations);
  const requests = older(cache?.requests);
  for (const l of parseEventLogs({ abi: reactiveAbi, logs: raw })) {
    if (l.eventName === 'Evaluated' && sameAddress(l.args.account, account)) {
      evaluations.push({
        originTx: toHex(l.args.originTxHash, { size: 32 }), reactiveTx: l.transactionHash!, selectedId: l.args.selectedId,
        available: l.args.availableCapital, deferred: l.args.deferredCount, block: l.blockNumber!,
      });
    } else if (l.eventName === 'SettlementRequested' && sameAddress(l.args.account, account)) {
      const block = l.blockNumber!;
      if (!reactiveTimes.has(block)) reactiveTimes.set(block, Number((await reactiveClient.getBlock({ blockNumber: block })).timestamp));
      requests.push({ id: l.args.id, originTx: toHex(l.args.originTxHash, { size: 32 }), reactiveTx: l.transactionHash!, block, time: reactiveTimes.get(block)! });
    }
  }
  const next = latest > CONFIRMED_DEPTH ? latest - CONFIRMED_DEPTH : 0n;
  reactiveCaches.set(account, { next: next > start ? next : start, evaluations, requests });
  return { evaluations, requests, inFlightId: state[3] };
}

export const useReactive = (account: Address) =>
  useQuery({ queryKey: ['reactive', account], queryFn: () => readReactive(account), enabled: !!contracts.reactive, refetchInterval: POLL_MS, retry: 1 });

/** Seconds of difference tolerated between the two chains' clocks when matching a request to its result. */
const CLOCK_SLACK = 5;

/** The request that led to a payment: the latest one for that obligation made before the payment landed. */
export const requestFor = (requests: SettlementRequest[], payment: Activity) =>
  payment.time === undefined ? undefined : requests.findLast((r) => r.id === payment.obligationId && r.time <= payment.time! + CLOCK_SLACK);

/** What came back for a request: the first payment or rejection of that obligation after it. */
export const resultOf = (activity: Activity[], request: SettlementRequest) =>
  activity.findLast((a) => (a.kind === 'payment' || a.kind === 'failed') && a.obligationId === request.id && (a.time ?? 0) >= request.time - CLOCK_SLACK);
