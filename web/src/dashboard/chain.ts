// Wallet and RPC clients.
import { createPublicClient, defineChain, http } from 'viem';
import { createConfig, injected } from 'wagmi';
import { chain, reactiveNetwork, rpcUrl } from './config';

export const publicClient = createPublicClient({ chain, transport: http(rpcUrl, { batch: true }) });

export const reactiveClient = createPublicClient({
  chain: defineChain({
    id: reactiveNetwork.id,
    name: reactiveNetwork.name,
    nativeCurrency: { name: reactiveNetwork.symbol, symbol: reactiveNetwork.symbol, decimals: 18 },
    rpcUrls: { default: { http: [reactiveNetwork.rpc] } },
  }),
  transport: http(reactiveNetwork.rpc),
});

export const wagmiConfig = createConfig({
  chains: [chain],
  // Browser wallets only. Installed wallets that announce themselves (EIP-6963) are added automatically.
  connectors: [injected()],
  // Only the selected chain is listed above; all three keys satisfy the type for any selection.
  transports: { 31337: http(rpcUrl), 84532: http(rpcUrl), 8453: http(rpcUrl) },
});
