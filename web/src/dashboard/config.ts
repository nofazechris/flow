// Which network and contracts the dashboard talks to. Both public deployments are built in, so the app needs no
// settings. It opens on mainnet; the person can switch to the testnet. Vite env variables override the testnet
// values (for a local chain or your own deployment).
import { getAddress, isAddress, type Address } from 'viem';
import { base, baseSepolia, foundry } from 'viem/chains';

const env = import.meta.env;
const address = (v: string | undefined): Address | undefined => (v && isAddress(v) ? getAddress(v) : undefined);

/** `local` = an Anvil chain on this computer, used for development only. */
export const isLocal = env.VITE_CHAIN === 'local';

export type Network = 'mainnet' | 'testnet';
const NETWORK_KEY = 'flow-network';

/** `?network=testnet` in the address wins and is remembered; otherwise the last choice, otherwise mainnet. */
function chosenNetwork(): Network {
  if (isLocal) return 'testnet';
  const asked = new URLSearchParams(location.search).get('network');
  if (asked === 'mainnet' || asked === 'testnet') localStorage.setItem(NETWORK_KEY, asked);
  const saved = localStorage.getItem(NETWORK_KEY);
  if (saved === 'mainnet' || saved === 'testnet') return saved;
  return env.MODE === 'testnet' ? 'testnet' : 'mainnet';
}

export const network = chosenNetwork();
export const isMainnet = network === 'mainnet';

/** Everything is read once at start-up, so a change of network reloads the app. */
export function switchNetwork(to: Network) {
  localStorage.setItem(NETWORK_KEY, to);
  location.assign('/app');
}

/** The FLOW deployments of 28 November 2026 (see the files in deployments/). All public information. */
const NETWORKS = {
  mainnet: {
    chain: base,
    name: 'Base mainnet',
    rpc: 'https://base-rpc.publicnode.com',
    explorer: 'https://basescan.org',
    reactive: { id: 1597, name: 'Reactive', symbol: 'REACT', rpc: 'https://mainnet-rpc.rnk.dev/', explorer: 'https://reactscan.net/' },
    deployed: {
      usdc: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
      vault: '0x6f6eabdb77ae4434cb58b94c19e0e758993d2525',
      controller: '0x90278935f9db7013b9e9ce4301c59db4e1296275',
      reactive: '0xb73c2258cc76157e5de535c0e7ed5549a6eb0a62',
      vaultBlock: '63449953',
      reactiveBlock: '10730685',
    },
  },
  testnet: {
    chain: baseSepolia,
    name: 'Base Sepolia',
    rpc: 'https://base-sepolia-rpc.publicnode.com',
    explorer: 'https://sepolia.basescan.org',
    reactive: { id: 5318007, name: 'Reactive Lasna', symbol: 'lREACT', rpc: 'https://lasna-rpc.rnk.dev/', explorer: 'https://lasna.reactscan.net/' },
    deployed: {
      usdc: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
      vault: '0xd91fccc39cd2af69485e84ad7faad69b6b178ef8',
      controller: '0x1b18ae9e83b63030a427e0457070b3af56d5873f',
      reactive: '0xb7d48dccec33299aecc0e78ea862b3334d551c1e',
      vaultBlock: '64688375',
      reactiveBlock: '9447354',
    },
  },
} as const;

const selected = NETWORKS[network];
/** Env overrides describe a testnet or local deployment, never the mainnet one. */
const override = (v: string | undefined): string | undefined => (isMainnet ? undefined : v);

export const chain = isLocal ? foundry : selected.chain;
export const networkName = isLocal ? 'Local test chain' : selected.name;
/** Base's own public endpoints limit event queries too tightly to load history. */
export const rpcUrl: string = override(env.VITE_RPC_URL) || (isLocal ? foundry.rpcUrls.default.http[0]! : selected.rpc);

const deployed = isLocal ? undefined : selected.deployed;

export const contracts = {
  usdc: address(override(env.VITE_USDC_ADDRESS) || deployed?.usdc),
  vault: address(override(env.VITE_VAULT_ADDRESS) || deployed?.vault),
  controller: address(override(env.VITE_CONTROLLER_ADDRESS) || deployed?.controller),
  reactive: address(override(env.VITE_REACTIVE_ADDRESS) || deployed?.reactive),
};

export const deployBlock = BigInt(override(env.VITE_VAULT_DEPLOY_BLOCK) || deployed?.vaultBlock || 0);
export const reactiveNetwork = { ...selected.reactive, rpc: override(env.VITE_REACTIVE_RPC_URL) || selected.reactive.rpc };
export const reactiveDeployBlock = BigInt(override(env.VITE_REACTIVE_DEPLOY_BLOCK) || deployed?.reactiveBlock || 0);

export const explorerTx = (hash: string) => (isLocal ? undefined : `${selected.explorer}/tx/${hash}`);
export const explorerAddress = (a: string) => (isLocal ? undefined : `${selected.explorer}/address/${a}`);
/** Reactscan has no documented deep link for these transactions, so link to the explorer itself. */
export const reactiveExplorer = selected.reactive.explorer;
