// Deploys FLOW to Base Sepolia + Reactive Lasna. TESTNETS ONLY — the script refuses any other chain.
//
//   npm run deploy -- check    read-only: shows balances and what is still missing
//   npm run deploy -- faucet   swaps a little Base Sepolia ETH for the Reactive test token (lREACT)
//   npm run deploy             deploys and funds the contracts (asks before sending anything)
//   npm run deploy -- funds     read-only: what is left to pay for reactions and callbacks
//   npm run deploy -- topup 0.5 adds that much lREACT to the automation's deposit (asks first)
//   npm run deploy -- withdraw-v1   returns the USDC left in the first, single-owner vault to its owner
//
// Reads secrets from ../.env and never prints them. Progress is saved after every transaction in
// ../deployments/base-sepolia-v2.json, so a run that stops half-way can simply be started again.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import {
  createPublicClient, createWalletClient, defineChain, erc20Abi, formatEther, formatUnits, getAddress, http, parseAbi, parseEther,
  type Abi, type Address, type Chain, type Hash, type Hex,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { baseSepolia } from 'viem/chains';

const root = resolve(import.meta.dirname, '..', '..');
const args = process.argv.slice(2);
const command = args.find((a) => !a.startsWith('--')) ?? 'deploy';
const option = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };

function fail(message: string): never {
  throw new Error(message);
}
// Report errors and let Node close its sockets itself: calling process.exit() with requests still open
// crashes Node on Windows.
process.on('uncaughtException', (error) => {
  console.error(`\n✗ ${error.message}`);
  process.exitCode = 1;
});

// ---------------------------------------------------------------- settings
const envPath = resolve(option('--env') ?? join(root, '.env'));
if (!existsSync(envPath)) fail(`No settings file at ${envPath}. Copy .env.example to .env first.`);
const env: Record<string, string> = {};
for (const line of readFileSync(envPath, 'utf8').split(/\r?\n/)) {
  const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)$/);
  if (match) env[match[1]!] = match[2]!.replace(/(^|\s+)#.*$/, '').trim().replace(/^["']|["']$/g, '');
}
const setting = (name: string, fallback: string) => env[name] || fallback;

const rawKey = env.DEPLOYER_PRIVATE_KEY ?? '';
const key = (rawKey.startsWith('0x') ? rawKey : `0x${rawKey}`) as Hex;
if (!/^0x[0-9a-fA-F]{64}$/.test(key)) fail('DEPLOYER_PRIVATE_KEY in .env is empty or not a 64-character private key.');
const account = privateKeyToAccount(key);

const USDC = getAddress(setting('USDC_ADDRESS', '0x036CbD53842c5426634e7929541eC2318f3dCF7e'));
const PROXY = getAddress(setting('CALLBACK_PROXY_ADDRESS', '0x476F44b11F5C942c58f4c8E3d0300E5710743585'));
const SYSTEM = getAddress(setting('REACTIVE_SYSTEM_CONTRACT', '0x8888888888888888888888888888888888888888'));
const FAUCET = getAddress(setting('REACTIVE_FAUCET_ADDRESS', '0x2afaFD298b23b62760711756088F75B7409f5967'));

const CONVERT_ETH = parseEther(setting('FAUCET_CONVERT_ETH', '0.05')); // ≈ 5 lREACT
const REACTIVE_BALANCE = parseEther(setting('REACTIVE_CONTRACT_BALANCE', '0.5'));
const REACTIVE_DEPOSIT = parseEther(setting('REACTIVE_DEPOSIT', '3'));
const CALLBACK_DEPOSIT = parseEther(setting('CALLBACK_DEPOSIT_ETH', '0.01'));
const GAS_ALLOWANCE_ETH = parseEther('0.002');
const GAS_ALLOWANCE_REACT = parseEther('0.5');

const baseChain = { ...baseSepolia, rpcUrls: { default: { http: [setting('BASE_SEPOLIA_RPC_URL', 'https://sepolia.base.org')] } } };
const lasna = defineChain({
  id: 5318007, name: 'Reactive Lasna', nativeCurrency: { name: 'lREACT', symbol: 'lREACT', decimals: 18 },
  rpcUrls: { default: { http: [setting('REACTIVE_RPC_URL', 'https://lasna-rpc.rnk.dev/')] } },
  fees: { maxPriorityFeePerGas: 1_000_000_000n },
});
// Lasna rejects a zero tip ("gas price below minimum"), yet its eth_fillTransaction fills one in, overriding
// the setting above. Leaving that method out makes viem work the fees out itself.
const lasnaTransport = http(undefined, { methods: { exclude: ['eth_fillTransaction'] } });

const connect = (chain: Chain, transport = http()) => ({
  chain,
  read: createPublicClient({ chain, transport, pollingInterval: 1000 }),
  write: createWalletClient({ chain, account, transport }),
});
const base = connect(baseChain);
const reactive = connect(lasna, lasnaTransport);

for (const side of [base, reactive]) {
  const id = await side.read.getChainId().catch(() => fail(`Cannot reach the ${side.chain.name} RPC endpoint.`));
  if (id !== side.chain.id) fail(`${side.chain.name} RPC reports chain ${id}, expected ${side.chain.id}. Refusing to continue.`);
}

// ---------------------------------------------------------------- progress
interface Step { tx: Hash; block: string; address?: Address }
const stateFile = resolve(env.DEPLOYMENT_FILE || join(root, 'deployments', 'base-sepolia-v2.json'));
const state: { deployer?: Address; steps: Record<string, Step> } = existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, 'utf8')) : { steps: {} };
if (state.deployer && state.deployer !== account.address) fail(`${stateFile} belongs to another wallet (${state.deployer}). Move it aside to start a new deployment.`);
const save = () => {
  mkdirSync(dirname(stateFile), { recursive: true });
  writeFileSync(stateFile, JSON.stringify({ deployer: account.address, ...state }, null, 2) + '\n');
};

async function balances() {
  const [eth, react, usdc] = await Promise.all([
    base.read.getBalance({ address: account.address }),
    reactive.read.getBalance({ address: account.address }),
    base.read.readContract({ address: USDC, abi: erc20Abi, functionName: 'balanceOf', args: [account.address] }),
  ]);
  return { eth, react, usdc };
}

function needs() {
  const done = state.steps;
  return {
    eth: (done.fundCallback ? 0n : CALLBACK_DEPOSIT) + (done.setCallbackController ? 0n : GAS_ALLOWANCE_ETH),
    react: (done.reactive ? 0n : REACTIVE_BALANCE) + (done.fundReactive ? 0n : REACTIVE_DEPOSIT) + (done.setController ? 0n : GAS_ALLOWANCE_REACT),
  };
}

async function report() {
  const have = await balances();
  const need = needs();
  console.log(`\nWallet           ${account.address}`);
  console.log(`Base Sepolia ETH ${formatEther(have.eth).padEnd(24)} need about ${formatEther(need.eth)} to deploy (+${formatEther(CONVERT_ETH)} if swapping for lREACT)`);
  console.log(`Reactive lREACT  ${formatEther(have.react).padEnd(24)} need about ${formatEther(need.react)}`);
  console.log(`Test USDC        ${formatUnits(have.usdc, 6).padEnd(24)} needed later for the demo (7.50 at 1/100 scale)`);
  console.log(`Completed steps  ${Object.keys(state.steps).join(', ') || 'none'}`);
  return { have, need };
}

async function ask(question: string) {
  if (args.includes('--yes')) return;
  const io = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await io.question(`\n${question} Type "yes" to continue: `);
  io.close();
  if (answer.trim().toLowerCase() !== 'yes') fail('Stopped. Nothing was sent.');
}

// ---------------------------------------------------------------- commands
async function run(): Promise<void> {
  if (command === 'check') {
    const { have, need } = await report();
    const next = have.react < need.react
      ? have.eth < need.eth + CONVERT_ETH ? 'Get more Base Sepolia ETH from a faucet.' : 'Run: npm run deploy -- faucet'
      : have.eth < need.eth ? 'Get more Base Sepolia ETH from a faucet.' : 'Ready. Run: npm run deploy';
    console.log(`\nNext: ${next}`);
    return;
  }

  if (command === 'faucet') {
    const { have, need } = await report();
    if (have.eth < CONVERT_ETH + need.eth) fail(`You need at least ${formatEther(CONVERT_ETH + need.eth)} Base Sepolia ETH for this swap and the deployment.`);
    await ask(`\nSend ${formatEther(CONVERT_ETH)} Base Sepolia (test) ETH to the Reactive faucet for about ${Number(formatEther(CONVERT_ETH)) * 100} lREACT?`);
    const hash = await base.write.writeContract({ address: FAUCET, abi: parseAbi(['function request(address) payable']), functionName: 'request', args: [account.address], value: CONVERT_ETH });
    const receipt = await base.read.waitForTransactionReceipt({ hash });
    if (receipt.status !== 'success') fail(`Faucet transaction reverted: ${hash}`);
    console.log(`Faucet transaction confirmed: ${hash}\nWaiting for the lREACT to arrive…`);
    for (let i = 0; i < 90; i++) {
      const now = await reactive.read.getBalance({ address: account.address });
      if (now > have.react) { console.log(`✓ lREACT balance is now ${formatEther(now)}.`); return; }
      await new Promise((r) => setTimeout(r, 2000));
    }
    fail('The lREACT has not arrived after 3 minutes. Run "npm run deploy -- check" again later.');
  }

  if (command === 'withdraw-v1') {
    // The first deployment had one vault per owner; whatever is left there stays withdrawable by that owner.
    const file = join(root, 'deployments', 'base-sepolia.json');
    if (!existsSync(file)) fail(`No earlier deployment recorded in ${file}.`);
    const old = JSON.parse(readFileSync(file, 'utf8')).steps.vault.address as Address;
    const abi = parseAbi(['function withdrawableBalance() view returns (uint256)', 'function withdraw(uint256 amount, address recipient)']);
    const free = await base.read.readContract({ address: old, abi, functionName: 'withdrawableBalance' });
    console.log(`\nFirst vault   ${old}\nWithdrawable  ${formatUnits(free, 6)} USDC`);
    if (free === 0n) { console.log('Nothing to withdraw.'); return; }
    await ask(`\nWithdraw ${formatUnits(free, 6)} test USDC from the first vault to ${account.address}?`);
    const hash = await base.write.writeContract({ address: old, abi, functionName: 'withdraw', args: [free, account.address] });
    const receipt = await base.read.waitForTransactionReceipt({ hash });
    if (receipt.status !== 'success') fail(`Withdrawal reverted: ${hash}`);
    console.log(`✓ Withdrawn. Transaction ${hash}`);
    return;
  }

  if (command === 'funds' || command === 'topup') {
    // Every reaction and callback is paid from deposits held for the two contracts. When one runs out,
    // payments stop until it is topped up.
    const r = state.steps.reactive?.address, c = state.steps.controller?.address;
    if (!r || !c) fail('Deploy the contracts first.');
    const abi = parseAbi(['function reserves(address) view returns (uint256)', 'function debts(address) view returns (uint256)', 'function depositTo(address) payable']);
    const held = async () => {
      const [rr, rd, cr, cd] = await Promise.all([
        reactive.read.readContract({ address: SYSTEM, abi, functionName: 'reserves', args: [r] }),
        reactive.read.readContract({ address: SYSTEM, abi, functionName: 'debts', args: [r] }),
        base.read.readContract({ address: PROXY, abi, functionName: 'reserves', args: [c] }),
        base.read.readContract({ address: PROXY, abi, functionName: 'debts', args: [c] }),
      ]);
      console.log(`\nAutomation (Reactive)  ${formatEther(rr)} lREACT held, ${formatEther(rd)} owed\nCallbacks (Base)       ${formatEther(cr)} ETH held, ${formatEther(cd)} owed`);
    };
    await held();
    if (command === 'funds') return;
    const given = args[args.indexOf('topup') + 1];
    if (!given || !/^\d+(\.\d+)?$/.test(given)) fail('Say how much lREACT to add, for example: npm run deploy -- topup 0.5');
    await ask(`\nAdd ${given} lREACT to the automation's deposit?`);
    const hash = await reactive.write.writeContract({ address: SYSTEM, abi, functionName: 'depositTo', args: [r], value: parseEther(given) });
    const receipt = await reactive.read.waitForTransactionReceipt({ hash });
    if (receipt.status !== 'success') fail(`Top-up reverted: ${hash}`);
    console.log(`✓ Added. Transaction ${hash}`);
    await held();
    return;
  }

  if (command !== 'deploy') fail(`Unknown command "${command}". Use check, faucet, funds, topup, withdraw-v1 or deploy.`);

  const { have, need } = await report();
  if (have.eth < need.eth) fail('Not enough Base Sepolia ETH.');
  if (have.react < need.react) fail('Not enough lREACT. Run: npm run deploy -- faucet');
  await ask('\nDeploy and fund the FLOW contracts on these two TEST networks?');

  function artifact(file: string, name: string): { abi: Abi; bytecode: Hex } {
    const path = join(root, 'contracts', 'out', file, `${name}.json`);
    if (!existsSync(path)) fail(`Missing ${path}. Run "forge build" in the contracts folder first.`);
    const json = JSON.parse(readFileSync(path, 'utf8'));
    return { abi: json.abi, bytecode: json.bytecode.object };
  }
  const vault = artifact('FlowVault.sol', 'FlowVault');
  const automation = artifact('FlowReactive.sol', 'FlowReactive');
  const controller = artifact('FlowCallbackController.sol', 'FlowCallbackController');

  async function step(name: string, side: typeof base, label: string, send: () => Promise<Hash>): Promise<Step> {
    const previous = state.steps[name];
    if (previous) { console.log(`• ${label} — already done`); return previous; }
    process.stdout.write(`• ${label}… `);
    const hash = await send();
    const receipt = await side.read.waitForTransactionReceipt({ hash, timeout: 180_000 });
    if (receipt.status !== 'success') fail(`${label} reverted: ${hash}`);
    const result: Step = { tx: hash, block: receipt.blockNumber.toString(), ...(receipt.contractAddress ? { address: receipt.contractAddress } : {}) };
    state.steps[name] = result;
    save();
    console.log(`done\n    ${result.address ? `address ${result.address}\n    ` : ''}tx ${hash}`);
    return result;
  }

  const v = await step('vault', base, 'FlowVault on Base Sepolia', () => base.write.deployContract({ ...vault, args: [USDC] }));
  const r = await step('reactive', reactive, 'FlowReactive on Reactive Lasna', () => reactive.write.deployContract({ ...automation, args: [BigInt(base.chain.id), v.address!], value: REACTIVE_BALANCE }));
  const c = await step('controller', base, 'FlowCallbackController on Base Sepolia', () => base.write.deployContract({ ...controller, args: [PROXY, r.address!, v.address!] }));
  await step('setController', reactive, 'Linking FlowReactive to the controller', () => reactive.write.writeContract({ address: r.address!, abi: automation.abi, functionName: 'setController', args: [c.address!] }));
  await step('setCallbackController', base, 'Authorising the controller on the vault', () => base.write.writeContract({ address: v.address!, abi: vault.abi, functionName: 'setCallbackController', args: [c.address!] }));
  const deposit = parseAbi(['function depositTo(address) payable']);
  await step('fundReactive', reactive, `Funding Reactive execution (${formatEther(REACTIVE_DEPOSIT)} lREACT)`, () => reactive.write.writeContract({ address: SYSTEM, abi: deposit, functionName: 'depositTo', args: [r.address!], value: REACTIVE_DEPOSIT }));
  await step('fundCallback', base, `Funding callbacks (${formatEther(CALLBACK_DEPOSIT)} ETH)`, () => base.write.writeContract({ address: PROXY, abi: deposit, functionName: 'depositTo', args: [c.address!], value: CALLBACK_DEPOSIT }));

  // Point the dashboard at the deployment (public addresses only).
  const webEnv = [
    '# Written by scripts/deploy.ts. Public addresses only.',
    `VITE_VAULT_ADDRESS=${v.address}`, `VITE_CONTROLLER_ADDRESS=${c.address}`, `VITE_REACTIVE_ADDRESS=${r.address}`,
    `VITE_VAULT_DEPLOY_BLOCK=${v.block}`, `VITE_REACTIVE_DEPLOY_BLOCK=${r.block}`, '',
  ].join('\n');
  const webDir = resolve(env.WEB_ENV_DIR || join(root, 'web'));
  // Local files only (Git ignores them). The hosted build uses the addresses in web/src/dashboard/config.ts.
  for (const file of ['.env.testnet.local', '.env.production.local']) writeFileSync(join(webDir, file), webEnv);

  console.log(`\n✓ FLOW is deployed.\n  Progress and transaction hashes: ${stateFile}\n  Dashboard on testnet: npm run dev:testnet`);
}

await run();
