// Wallet and RPC clients.
import { createPublicClient, defineChain, http } from 'viem';
import { createConfig, injected } from 'wagmi';
import { chain, reactiveRpcUrl, rpcUrl } from './config';

export const publicClient = createPublicClient({ chain, transport: http(rpcUrl, { batch: true }) });

export const reactiveClient = createPublicClient({
  chain: defineChain({
    id: 5318007,
    name: 'Reactive Lasna',
    nativeCurrency: { name: 'lREACT', symbol: 'lREACT', decimals: 18 },
    rpcUrls: { default: { http: [reactiveRpcUrl] } },
  }),
  transport: http(reactiveRpcUrl),
});

export const wagmiConfig = createConfig({
  chains: [chain],
  // Browser wallets only. Installed wallets that announce themselves (EIP-6963) are added automatically.
  connectors: [injected()],
  // Only the configured chain is listed above; both keys satisfy the type for either configuration.
  transports: { 31337: http(rpcUrl), 84532: http(rpcUrl) },
});
