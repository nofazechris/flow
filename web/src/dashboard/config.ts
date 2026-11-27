// Which chain and contracts the dashboard talks to. Everything comes from Vite env variables.
import { getAddress, isAddress, type Address } from 'viem';
import { baseSepolia, foundry } from 'viem/chains';

const env = import.meta.env;
const address = (v: string | undefined): Address | undefined => (v && isAddress(v) ? getAddress(v) : undefined);

/** `local` = an Anvil chain on this computer, used for development only. */
export const isLocal = env.VITE_CHAIN === 'local';
export const chain = isLocal ? foundry : baseSepolia;
export const networkName = isLocal ? 'Local test chain' : 'Base Sepolia';
/** Base's own public endpoint answers event queries for only 200 blocks at a time, too few to load history. */
export const rpcUrl: string = env.VITE_RPC_URL || (isLocal ? chain.rpcUrls.default.http[0]! : 'https://base-sepolia-rpc.publicnode.com');

export const contracts = {
  usdc: address(env.VITE_USDC_ADDRESS) ?? (isLocal ? undefined : ('0x036CbD53842c5426634e7929541eC2318f3dCF7e' as Address)),
  vault: address(env.VITE_VAULT_ADDRESS),
  controller: address(env.VITE_CONTROLLER_ADDRESS),
  reactive: address(env.VITE_REACTIVE_ADDRESS),
};

export const deployBlock = BigInt(env.VITE_VAULT_DEPLOY_BLOCK || 0);
export const reactiveRpcUrl: string = env.VITE_REACTIVE_RPC_URL || 'https://lasna-rpc.rnk.dev/';
export const reactiveDeployBlock = BigInt(env.VITE_REACTIVE_DEPLOY_BLOCK || 0);

export const explorerTx = (hash: string) => (isLocal ? undefined : `https://sepolia.basescan.org/tx/${hash}`);
export const explorerAddress = (a: string) => (isLocal ? undefined : `https://sepolia.basescan.org/address/${a}`);
/** Reactscan has no documented deep link for Lasna transactions, so link to the explorer itself. */
export const reactiveExplorer = 'https://lasna.reactscan.net/';
