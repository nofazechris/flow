// Local development chain: starts Anvil, deploys the real FlowVault with a test USDC, seeds the demo's
// starting state and points the dashboard at it. Nothing here touches a public network, and there is no
// Reactive Network locally — results from this chain are NOT evidence of on-chain automation.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createPublicClient, createWalletClient, http, stringToHex, type Abi, type Address, type Hex } from 'viem';
import { foundry } from 'viem/chains';

const root = join(import.meta.dirname, '..');
const out = join(root, '..', 'contracts', 'out');
const bundled = join(homedir(), '.foundry', 'bin', process.platform === 'win32' ? 'anvil.exe' : 'anvil');
const anvil = spawn(existsSync(bundled) ? bundled : 'anvil', ['--silent'], { stdio: 'inherit' });
anvil.on('exit', (code) => process.exit(code ?? 0));
process.on('SIGINT', () => anvil.kill());

const transport = http('http://127.0.0.1:8545');
const client = createPublicClient({ chain: foundry, transport, pollingInterval: 100 });
const wallet = createWalletClient({ chain: foundry, transport });
// Anvil's public, unlocked development accounts.
const user: Address = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';
const callback: Address = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
const supplier: Address = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC';
const contractor: Address = '0x90F79bf6EB2c4f870365E785982E1f101E93b906';
const usd = (n: number) => BigInt(n) * 1_000_000n;

for (let i = 0; ; i++) {
  try { await client.getBlockNumber({ cacheTime: 0 }); break; }
  catch (error) { if (i > 100) throw error; await new Promise((r) => setTimeout(r, 100)); }
}

function artifact(file: string, name: string): { abi: Abi; bytecode: Hex } {
  const path = join(out, file, `${name}.json`);
  if (!existsSync(path)) throw new Error(`Missing ${path}. Run "forge build" in the contracts folder first.`);
  const json = JSON.parse(readFileSync(path, 'utf8'));
  return { abi: json.abi, bytecode: json.bytecode.object };
}

async function deploy(a: { abi: Abi; bytecode: Hex }, args: unknown[]) {
  const hash = await wallet.deployContract({ ...a, args, account: user });
  return (await client.waitForTransactionReceipt({ hash })).contractAddress!;
}

const token = artifact('FlowFixture.sol', 'MockUSDC');
const vaultArtifact = artifact('FlowVault.sol', 'FlowVault');
const usdc = await deploy(token, []);
const vault = await deploy(vaultArtifact, [usdc]);

async function send(address: Address, abi: Abi, functionName: string, args: unknown[]) {
  const hash = await wallet.writeContract({ address, abi, functionName, args, account: user });
  await client.waitForTransactionReceipt({ hash });
}
const v = (fn: string, args: unknown[]) => send(vault, vaultArtifact.abi, fn, args);
const name = (text: string) => stringToHex(text, { size: 32 });

await send(usdc, token.abi, 'mint', [user, usd(2000)]);
await v('setCallbackController', [callback]);
await v('setProtectedReserve', [usd(300)]);
await send(usdc, token.abi, 'approve', [vault, usd(100)]);
await v('deposit', [usd(100)]);
await v('createAndApprove', [name('Supplier A'), supplier, usd(250), 1, 0n, 0n]);
await v('createAndApprove', [name('Contractor B'), contractor, usd(180), 2, 0n, 0n]);

writeFileSync(
  join(root, '.env.localchain.local'),
  ['# Written by scripts/local-chain.ts — local development only.', 'VITE_CHAIN=local', `VITE_VAULT_ADDRESS=${vault}`, `VITE_USDC_ADDRESS=${usdc}`, 'VITE_VAULT_DEPLOY_BLOCK=1', ''].join('\n'),
);
console.log(`\nLocal chain ready on http://127.0.0.1:8545\n  FlowVault ${vault}\n  Test USDC ${usdc}\nIn a second window run: npm run dev:local
Keep this window open. Press Ctrl+C to stop.`);
