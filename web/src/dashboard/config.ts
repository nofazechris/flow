// Which chain and contracts the dashboard talks to. The public testnet deployment is built in, so the app needs
// no settings; Vite env variables override it (for a local chain or your own deployment).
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

/** The FLOW deployment of 28 November 2026 (see deployments/base-sepolia-v2.json). All public information. */
const deployed = isLocal
  ? undefined
  : {
      usdc: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
      vault: '0xd91fccc39cd2af69485e84ad7faad69b6b178ef8',
      controller: '0x1b18ae9e83b63030a427e0457070b3af56d5873f',
      reactive: '0xb7d48dccec33299aecc0e78ea862b3334d551c1e',
      vaultBlock: '64688375',
      reactiveBlock: '9447354',
    };

export const contracts = {
  usdc: address(env.VITE_USDC_ADDRESS || deployed?.usdc),
  vault: address(env.VITE_VAULT_ADDRESS || deployed?.vault),
  controller: address(env.VITE_CONTROLLER_ADDRESS || deployed?.controller),
  reactive: address(env.VITE_REACTIVE_ADDRESS || deployed?.reactive),
};

export const deployBlock = BigInt(env.VITE_VAULT_DEPLOY_BLOCK || deployed?.vaultBlock || 0);
export const reactiveRpcUrl: string = env.VITE_REACTIVE_RPC_URL || 'https://lasna-rpc.rnk.dev/';
export const reactiveDeployBlock = BigInt(env.VITE_REACTIVE_DEPLOY_BLOCK || deployed?.reactiveBlock || 0);

export const explorerTx = (hash: string) => (isLocal ? undefined : `https://sepolia.basescan.org/tx/${hash}`);
export const explorerAddress = (a: string) => (isLocal ? undefined : `https://sepolia.basescan.org/address/${a}`);
/** Reactscan has no documented deep link for Lasna transactions, so link to the explorer itself. */
export const reactiveExplorer = 'https://lasna.reactscan.net/';
