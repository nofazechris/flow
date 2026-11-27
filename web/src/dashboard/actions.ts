// Wallet transactions. Every one is simulated first (so a revert is explained before the wallet opens),
// signed by the user, and only reported as done after a successful receipt.
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useState } from 'react';
import { BaseError, ContractFunctionRevertedError, erc20Abi, type Address, type Hash } from 'viem';
import { getConnection, switchChain, writeContract } from 'wagmi/actions';
import { vaultAbi } from './abi';
import { publicClient, wagmiConfig } from './chain';
import { chain, contracts } from './config';
import { encodeRef } from './format';

async function ready(): Promise<Address> {
  if (!contracts.vault) throw new Error('Your vault is not deployed yet, so nothing can be sent.');
  const connection = getConnection(wagmiConfig);
  if (!connection.address) throw new Error('Connect your wallet first.');
  if (connection.chainId !== chain.id) await switchChain(wagmiConfig, { chainId: chain.id });
  return connection.address;
}

type VaultWrite =
  | { functionName: 'deposit'; args: readonly [bigint] }
  | { functionName: 'withdraw'; args: readonly [bigint, Address] }
  | { functionName: 'setProtectedReserve'; args: readonly [bigint] }
  | { functionName: 'createObligation' | 'createAndApprove'; args: readonly [`0x${string}`, Address, bigint, number, bigint, bigint] }
  | { functionName: 'approveObligation' | 'cancelObligation'; args: readonly [bigint] }
  | { functionName: 'setAutomationPaused'; args: readonly [boolean] }
  | { functionName: 'requestEvaluation'; args: readonly [] };

/** The wallet's EIP-1193 code anywhere in an error and its causes. */
function hasCode(error: unknown, code: number): boolean {
  for (let e = error as { code?: unknown; cause?: unknown } | undefined; e; e = e.cause as typeof e) if (e.code === code) return true;
  return false;
}
/** 4100: the wallet says this site may not use that account or method. */
const UNAUTHORIZED = 4100;
const REJECTED = 4001;

/**
 * Sends through the wallet. A wallet can stop allowing a site (locked, account switched, permission removed)
 * while the app still shows it as connected, so on a refusal ask for permission again and retry once.
 */
async function send(request: () => Promise<Hash>): Promise<Hash> {
  try {
    return await request();
  } catch (error) {
    if (!hasCode(error, UNAUTHORIZED)) throw error;
    const provider = (await getConnection(wagmiConfig).connector?.getProvider()) as
      | { request: (args: { method: string; params?: unknown[] }) => Promise<unknown> }
      | undefined;
    if (!provider) throw error;
    try {
      await provider.request({ method: 'wallet_requestPermissions', params: [{ eth_accounts: {} }] });
    } catch (denied) {
      if (hasCode(denied, REJECTED)) throw denied;
      await provider.request({ method: 'eth_requestAccounts' }); // wallets without wallet_requestPermissions
    }
    // Some wallets grant networks separately; switching to the current one is harmless where they do not.
    await provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: `0x${chain.id.toString(16)}` }] }).catch(() => undefined);
    return request();
  }
}

async function vaultWrite(call: VaultWrite): Promise<Hash> {
  const account = await ready();
  const { request } = await publicClient.simulateContract({ address: contracts.vault!, abi: vaultAbi, account, ...call } as never);
  return send(() => writeContract(wagmiConfig, request as never));
}

async function confirm(hash: Hash) {
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success') throw new Error('The transaction was mined but reverted. No funds moved.');
}

export const vaultActions = {
  /** Approves USDC first when the existing allowance is too small. */
  async deposit(amount: bigint): Promise<Hash> {
    const account = await ready();
    const allowance = await publicClient.readContract({ address: contracts.usdc!, abi: erc20Abi, functionName: 'allowance', args: [account, contracts.vault!] });
    if (allowance < amount) {
      await confirm(await send(() => writeContract(wagmiConfig, { address: contracts.usdc!, abi: erc20Abi, functionName: 'approve', args: [contracts.vault!, amount] })));
    }
    return vaultWrite({ functionName: 'deposit', args: [amount] });
  },
  async withdraw(amount: bigint) {
    return vaultWrite({ functionName: 'withdraw', args: [amount, await ready()] });
  },
  setReserve: (amount: bigint) => vaultWrite({ functionName: 'setProtectedReserve', args: [amount] }),
  /** `interval` 0 pays once; `firstDueAt` 0 means as soon as possible. `approve` also authorises payment. */
  create: (name: string, recipient: Address, amount: bigint, priority: number, interval: number, firstDueAt: number, approve: boolean) =>
    vaultWrite({
      functionName: approve ? 'createAndApprove' : 'createObligation',
      args: [encodeRef(name), recipient, amount, priority, BigInt(interval), BigInt(firstDueAt)],
    }),
  approve: (id: bigint) => vaultWrite({ functionName: 'approveObligation', args: [id] }),
  cancel: (id: bigint) => vaultWrite({ functionName: 'cancelObligation', args: [id] }),
  setPaused: (paused: boolean) => vaultWrite({ functionName: 'setAutomationPaused', args: [paused] }),
  requestEvaluation: () => vaultWrite({ functionName: 'requestEvaluation', args: [] }),
};

const REVERTS: Record<string, string> = {
  NotYourObligation: 'That obligation belongs to another account.',
  ExceedsWithdrawable: 'That is more than the vault allows you to withdraw.',
  TooManyApproved: 'You already have the maximum number of approved obligations (20).',
  IntervalTooShort: 'A repeating payment must repeat every 5 minutes or longer.',
  WrongStatus: 'This obligation is no longer in a state that allows that action.',
  ReserveBreach: 'The vault refused: paying this would breach the protected reserve.',
  NotNextInLine: 'A higher-priority obligation is next in line.',
  InvalidRecipient: 'That recipient address is not allowed.',
};

export function describeError(error: unknown): string {
  if (hasCode(error, REJECTED)) return 'You cancelled the request in your wallet.';
  if (hasCode(error, UNAUTHORIZED)) {
    const address = getConnection(wagmiConfig).address;
    return `Your wallet has not allowed this site to use ${address ? `account ${address.slice(0, 6)}…${address.slice(-4)}` : 'that account'}. Unlock the wallet, remove this site from its connected sites, then disconnect here and sign in again.`;
  }
  if (error instanceof BaseError) {
    const reverted = error.walk((e) => e instanceof ContractFunctionRevertedError) as ContractFunctionRevertedError | null;
    const name = reverted?.data?.errorName;
    if (name) return REVERTS[name] ?? `The contract rejected this: ${name}.`;
    if (/user rejected|denied/i.test(error.shortMessage)) return 'You cancelled the request in your wallet.';
    return error.shortMessage;
  }
  return error instanceof Error ? error.message : 'Something went wrong.';
}

export type TxState =
  | { phase: 'idle' }
  | { phase: 'wallet' }
  | { phase: 'pending'; hash: Hash }
  | { phase: 'confirmed'; hash: Hash }
  | { phase: 'failed'; error: string; hash?: Hash };

export function useTx() {
  const [tx, setTx] = useState<TxState>({ phase: 'idle' });
  const queries = useQueryClient();
  const run = useCallback(
    async (send: () => Promise<Hash>): Promise<boolean> => {
      let hash: Hash | undefined;
      setTx({ phase: 'wallet' });
      try {
        hash = await send();
        setTx({ phase: 'pending', hash });
        await confirm(hash);
        await queries.invalidateQueries();
        setTx({ phase: 'confirmed', hash });
        return true;
      } catch (error) {
        setTx({ phase: 'failed', error: describeError(error), hash });
        return false;
      }
    },
    [queries],
  );
  return { tx, run, reset: useCallback(() => setTx({ phase: 'idle' }), []) };
}
