// FLOW on MAINNET: Base (8453) and Reactive (1597). Every command that sends a transaction spends REAL money
// and asks first.
//
//   npm run mainnet -- check      balances, what is needed and a dry run of the deployment (sends nothing)
//   npm run mainnet -- deploy     deploys, links and funds the three contracts
//   npm run mainnet -- demo       makes two real payments: one at once, one set off by Reactive's timer
//                                 (--amount 0.05 each by default, --to 0x… to pay another wallet)
//   npm run mainnet -- verify     publishes the contract source to Sourcify (sends no transaction)
//   npm run mainnet -- funds      shows the automation and callback deposits
//   npm run mainnet -- withdraw   returns unused USDC from the vault to your wallet
//
// Use a NEW wallet that holds only what you are prepared to lose: these contracts are not audited.
// Its key goes in ../.env.mainnet (ignored by Git) as DEPLOYER_PRIVATE_KEY and is never printed.
// Progress is saved after every transaction in ../deployments/base-mainnet.json, so a run that stops half-way
// can simply be started again. The web app is not touched.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import {
  createPublicClient, createWalletClient, defineChain, encodeDeployData, erc20Abi, formatEther, formatUnits, getAddress,
  http, parseAbi, parseEther, parseEventLogs, parseUnits, stringToHex, toHex,
  type Abi, type Address, type Chain, type Hash, type Hex,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { base as baseMainnet } from 'viem/chains';
import { controllerEventsAbi, reactiveAbi, vaultAbi } from '../src/dashboard/abi.ts';

const root = resolve(import.meta.dirname, '..', '..');
const args = process.argv.slice(2);
const command = args.find((a) => !a.startsWith('--')) ?? 'check';
const option = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };

function fail(message: string): never {
  throw new Error(message);
}
// Report errors and let Node close its sockets itself (process.exit() with open requests crashes on Windows).
process.on('uncaughtException', (error: Error & { shortMessage?: string }) => {
  console.error(`\n✗ ${error.shortMessage ?? error.message}`);
  process.exitCode = 1;
});

// ---------------------------------------------------------------- fixed mainnet addresses
const USDC = getAddress('0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913'); // Circle's USDC on Base
const PROXY = getAddress('0xCc780DdE33f56f55dE778D42c930959374a4a068'); // Reactive callback proxy on Base
const SYSTEM = getAddress('0x8888888888888888888888888888888888888888'); // Reactive system contract

// ---------------------------------------------------------------- settings
const envPath = resolve(option('--env') ?? join(root, '.env.mainnet'));
const env: Record<string, string> = {};
if (existsSync(envPath)) {
  for (const line of readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)$/);
    if (match) env[match[1]!] = match[2]!.replace(/(^|\s+)#.*$/, '').trim().replace(/^["']|["']$/g, '');
  }
}
const setting = (name: string, fallback: string) => env[name] || fallback;

/** A small amount from the settings file, refused above `most` so that a typing slip cannot spend much. */
function amount(name: string, fallback: string, most: string): bigint {
  const value = parseEther(setting(name, fallback));
  if (value > parseEther(most)) fail(`${name} is above the safety limit of ${most}.`);
  return value;
}
const REACTIVE_BALANCE = amount('REACTIVE_CONTRACT_BALANCE', '0.05', '5');
const REACTIVE_DEPOSIT = amount('REACTIVE_DEPOSIT', '20', '100');
const CALLBACK_DEPOSIT = amount('CALLBACK_DEPOSIT_ETH', '0.0003', '0.002');
const ETH_FOR_FEES = parseEther('0.00005');
const REACT_FOR_FEES = parseEther('1');

const rawKey = env.DEPLOYER_PRIVATE_KEY ?? '';
const key = (rawKey.startsWith('0x') ? rawKey : `0x${rawKey}`) as Hex;
const account = /^0x[0-9a-fA-F]{64}$/.test(key) ? privateKeyToAccount(key) : undefined;
if (rawKey && !account) fail('DEPLOYER_PRIVATE_KEY in .env.mainnet is not a 64-character private key.');
if (!account && command !== 'check' && command !== 'verify') fail('Put the new wallet\'s DEPLOYER_PRIVATE_KEY in .env.mainnet first.');

const baseChain = { ...baseMainnet, rpcUrls: { default: { http: [setting('BASE_MAINNET_RPC_URL', 'https://base-rpc.publicnode.com')] } } };
const reactiveChain = defineChain({
  id: 1597, name: 'Reactive', nativeCurrency: { name: 'REACT', symbol: 'REACT', decimals: 18 },
  rpcUrls: { default: { http: [setting('REACTIVE_MAINNET_RPC_URL', 'https://mainnet-rpc.rnk.dev/')] } },
  fees: { maxPriorityFeePerGas: 1_000_000_000n },
});
// As on the testnet: the node's eth_fillTransaction proposes a zero tip, which it then rejects.
const reactiveTransport = http(undefined, { methods: { exclude: ['eth_fillTransaction'] } });

const connect = (chain: Chain, transport = http()) => ({
  chain,
  read: createPublicClient({ chain, transport, pollingInterval: 1000 }),
  write: createWalletClient({ chain, account, transport }),
});
const base = connect(baseChain);
const reactive = connect(reactiveChain, reactiveTransport);

// ---------------------------------------------------------------- progress
interface Step { tx: Hash; block: string; address?: Address }
interface Evidence { label: string; obligation: string; origin: Hash; reactive: Hash; payment: Hash }
const stateFile = resolve(env.DEPLOYMENT_FILE || join(root, 'deployments', 'base-mainnet.json'));
const state: { deployer?: Address; steps: Record<string, Step>; evidence?: Evidence[] } =
  existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, 'utf8')) : { steps: {} };
if (account && state.deployer && state.deployer !== account.address) fail(`${stateFile} belongs to another wallet (${state.deployer}).`);
const save = () => {
  mkdirSync(dirname(stateFile), { recursive: true });
  writeFileSync(stateFile, JSON.stringify({ deployer: account?.address, ...state }, null, 2) + '\n');
};

async function ask(question: string) {
  const io = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await io.question(`\n${question}\nThis uses REAL money. Type "mainnet" to continue: `);
  io.close();
  if (answer.trim().toLowerCase() !== 'mainnet') fail('Stopped. Nothing was sent.');
}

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

interface Artifact { abi: Abi; bytecode: Hex }
function artifact(file: string, name: string): Artifact {
  const path = join(root, 'contracts', 'out', file, `${name}.json`);
  if (!existsSync(path)) fail(`Missing ${path}. Run "forge build" in the contracts folder first.`);
  const json = JSON.parse(readFileSync(path, 'utf8'));
  return { abi: json.abi, bytecode: json.bytecode.object };
}

/** Confirms both endpoints and the addresses this script relies on before anything else happens. */
async function preflight() {
  for (const side of [base, reactive]) {
    const id = await side.read.getChainId().catch(() => fail(`Cannot reach the ${side.chain.name} RPC endpoint.`));
    if (id !== side.chain.id) fail(`${side.chain.name} RPC reports chain ${id}, expected ${side.chain.id}. Refusing to continue.`);
  }
  const [symbol, decimals, proxyCode] = await Promise.all([
    base.read.readContract({ address: USDC, abi: erc20Abi, functionName: 'symbol' }),
    base.read.readContract({ address: USDC, abi: erc20Abi, functionName: 'decimals' }),
    base.read.getCode({ address: PROXY }),
  ]);
  if (symbol !== 'USDC' || decimals !== 6) fail('The USDC address does not answer as USDC.');
  if (!proxyCode) fail('No contract at the callback proxy address.');
}

async function balances(owner: Address) {
  const [eth, react, usdc] = await Promise.all([
    base.read.getBalance({ address: owner }),
    reactive.read.getBalance({ address: owner }),
    base.read.readContract({ address: USDC, abi: erc20Abi, functionName: 'balanceOf', args: [owner] }),
  ]);
  return { eth, react, usdc };
}

/** Estimates each deployment on the live chains without sending it; a constructor that would revert fails here. */
async function dryRun() {
  const from = account?.address ?? getAddress('0x000000000000000000000000000000000000dEaD');
  const placeholder = getAddress('0x1111111111111111111111111111111111111111');
  const stateOverride = [{ address: from, balance: parseEther('1000') }];
  const estimate = (side: typeof base, a: Artifact, constructorArgs: unknown[], value = 0n) =>
    side.read.estimateGas({ account: from, data: encodeDeployData({ ...a, args: constructorArgs }), value, stateOverride });
  const vault = await estimate(base, artifact('FlowVault.sol', 'FlowVault'), [USDC]);
  const automation = await estimate(reactive, artifact('FlowReactive.sol', 'FlowReactive'), [BigInt(base.chain.id), placeholder], REACTIVE_BALANCE);
  const controller = await estimate(base, artifact('FlowCallbackController.sol', 'FlowCallbackController'), [PROXY, placeholder, placeholder]);
  // The highest price a transaction may be offered at: the wallet must be able to cover this.
  const [basePrice, reactivePrice] = await Promise.all([base, reactive].map(async (side) => (await side.read.estimateFeesPerGas()).maxFeePerGas!));
  const fees = { eth: (vault + controller) * basePrice!, react: automation * reactivePrice! };
  console.log('\nDry run (nothing sent)');
  console.log(`  FlowVault               ${vault} gas`);
  console.log(`  FlowReactive            ${automation} gas, subscriptions accepted`);
  console.log(`  FlowCallbackController  ${controller} gas`);
  console.log(`  Gas fees now            at most ${formatEther(fees.eth)} ETH and ${formatEther(fees.react)} REACT`);
  return fees;
}

function needs() {
  const done = state.steps;
  return {
    eth: (done.fundCallback ? 0n : CALLBACK_DEPOSIT) + ETH_FOR_FEES,
    react: (done.reactive ? 0n : REACTIVE_BALANCE) + (done.fundReactive ? 0n : REACTIVE_DEPOSIT) + (done.setController ? 0n : REACT_FOR_FEES),
  };
}

async function report(owner: Address) {
  const have = await balances(owner);
  const need = needs();
  const mark = (ok: boolean) => (ok ? 'ok' : 'NOT ENOUGH');
  console.log(`\nWallet      ${owner}`);
  console.log(`Base ETH    have ${formatEther(have.eth)}, need about ${formatEther(need.eth)}  ${mark(have.eth >= need.eth)}`);
  console.log(`REACT       have ${formatEther(have.react)}, need about ${formatEther(need.react)}  ${mark(have.react >= need.react)}`);
  console.log(`USDC        have ${formatUnits(have.usdc, 6)}, the demo needs 0.10  ${mark(have.usdc >= 100_000n)}`);
  console.log(`Done        ${Object.keys(state.steps).join(', ') || 'nothing yet'}`);
  return { have, need };
}

function deployed() {
  const vault = state.steps.vault?.address, automation = state.steps.reactive?.address, controller = state.steps.controller?.address;
  if (!vault || !automation || !controller || !state.steps.fundCallback) fail('Finish "npm run mainnet -- deploy" first.');
  return { vault, automation, controller };
}

async function deploy(owner: Address) {
  const { have, need } = await report(owner);
  if (have.eth < need.eth) fail('Not enough ETH on Base.');
  if (have.react < need.react) fail('Not enough REACT on the Reactive network.');
  const fees = await dryRun();
  // Twice the estimate, so that a rise in gas prices does not stop the deployment half-way.
  const eth = need.eth + fees.eth * 2n;
  if (!state.steps.vault && have.eth < eth) fail(`Gas prices are high: about ${formatEther(eth)} ETH on Base is needed. Add ETH or try later.`);
  await ask(`\nDeploy FLOW to Base and Reactive MAINNET, and deposit ${formatEther(REACTIVE_DEPOSIT)} REACT and ${formatEther(CALLBACK_DEPOSIT)} ETH to pay for automation?`);

  const vault = artifact('FlowVault.sol', 'FlowVault');
  const automation = artifact('FlowReactive.sol', 'FlowReactive');
  const controller = artifact('FlowCallbackController.sol', 'FlowCallbackController');
  const who = account!;
  const v = await step('vault', base, 'FlowVault on Base', () => base.write.deployContract({ ...vault, args: [USDC], account: who }));
  const r = await step('reactive', reactive, 'FlowReactive on Reactive', () => reactive.write.deployContract({ ...automation, args: [BigInt(base.chain.id), v.address!], value: REACTIVE_BALANCE, account: who }));
  const c = await step('controller', base, 'FlowCallbackController on Base', () => base.write.deployContract({ ...controller, args: [PROXY, r.address!, v.address!], account: who }));
  await step('setController', reactive, 'Linking FlowReactive to the controller', () => reactive.write.writeContract({ address: r.address!, abi: automation.abi, functionName: 'setController', args: [c.address!], account: who }));
  await step('setCallbackController', base, 'Authorising the controller on the vault', () => base.write.writeContract({ address: v.address!, abi: vault.abi, functionName: 'setCallbackController', args: [c.address!], account: who }));
  const deposit = parseAbi(['function depositTo(address) payable']);
  await step('fundReactive', reactive, `Funding Reactive execution (${formatEther(REACTIVE_DEPOSIT)} REACT)`, () => reactive.write.writeContract({ address: SYSTEM, abi: deposit, functionName: 'depositTo', args: [r.address!], value: REACTIVE_DEPOSIT, account: who }));
  await step('fundCallback', base, `Funding callbacks (${formatEther(CALLBACK_DEPOSIT)} ETH)`, () => base.write.writeContract({ address: PROXY, abi: deposit, functionName: 'depositTo', args: [c.address!], value: CALLBACK_DEPOSIT, account: who }));
  console.log(`\n✓ FLOW is on mainnet. Record: ${stateFile}\n  Next: npm run mainnet -- verify, then npm run mainnet -- demo`);
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Waits for an obligation's payment, then finds the Reactive transaction that requested it. */
async function follow(label: string, id: bigint, fromBlock: bigint, minutes: number) {
  const { vault, automation, controller } = deployed();
  process.stdout.write(`  waiting for the payment (up to ${minutes} minutes)… `);
  const until = Date.now() + minutes * 60_000;
  let payment: Hash | undefined;
  while (!payment) {
    const logs = await base.read.getLogs({ address: [vault, controller], fromBlock, toBlock: 'latest' }).catch(() => []);
    payment = parseEventLogs({ abi: vaultAbi, logs, eventName: 'PaymentExecuted' }).find((l) => l.args.id === id)?.transactionHash;
    if (!payment) {
      const refused = parseEventLogs({ abi: controllerEventsAbi, logs, eventName: 'SettlementRejected' }).find((l) => l.args.id === id);
      if (refused) fail(`The vault refused this payment (no money moved): https://basescan.org/tx/${refused.transactionHash}`);
      if (Date.now() > until) fail('No payment yet. Run "npm run mainnet -- funds" to check the deposits, then "demo" again to keep waiting.');
      await wait(5000);
    }
  }
  console.log('paid');
  const latest = await reactive.read.getBlockNumber({ cacheTime: 0 });
  const first = BigInt(state.steps.reactive!.block);
  let found: { tx: Hash; origin: Hash } | undefined;
  for (let to = latest; !found && to >= first; to -= 5000n) {
    const logs = await reactive.read.getLogs({ address: automation, fromBlock: to - 4999n > first ? to - 4999n : first, toBlock: to });
    const request = parseEventLogs({ abi: reactiveAbi, logs, eventName: 'SettlementRequested' }).findLast((l) => l.args.id === id);
    if (request) found = { tx: request.transactionHash, origin: toHex(request.args.originTxHash, { size: 32 }) };
  }
  if (!found) fail('Paid, but the Reactive request was not found.');
  const entry: Evidence = { label, obligation: String(id), origin: found.origin, reactive: found.tx, payment };
  state.evidence = [...(state.evidence ?? []).filter((e) => e.obligation !== entry.obligation), entry];
  save();
  console.log(`    origin    ${entry.origin}\n    reactive  ${entry.reactive}\n    payment   https://basescan.org/tx/${entry.payment}`);
}

async function demo(owner: Address) {
  const { vault } = deployed();
  const each = parseUnits(option('--amount') ?? '0.05', 6);
  if (each === 0n || each > parseUnits('0.5', 6)) fail('--amount must be above 0 and at most 0.5 USDC.');
  const to = getAddress(option('--to') ?? owner);
  const read = { address: vault, abi: vaultAbi } as const;
  const who = account!;

  const outstanding = (state.steps.demoNow ? 0n : each) + (state.steps.demoTimed ? 0n : each);
  const [inVault, committed, reserve] = await Promise.all([
    base.read.readContract({ ...read, functionName: 'balanceOf', args: [owner] }),
    base.read.readContract({ ...read, functionName: 'totalCommitted', args: [owner] }),
    base.read.readContract({ ...read, functionName: 'protectedReserve', args: [owner] }),
  ]);
  const wanted = outstanding + committed + reserve;
  const deposit = wanted > inVault ? wanted - inVault : 0n;
  if (outstanding > 0n) {
    const held = (await balances(owner)).usdc;
    if (held < deposit) fail(`The wallet holds ${formatUnits(held, 6)} USDC on Base; ${formatUnits(deposit, 6)} is needed.`);
    await ask(`Deposit ${formatUnits(deposit, 6)} USDC and approve payment(s) totalling ${formatUnits(outstanding, 6)} USDC to ${to}?`);
  }
  if (deposit > 0n) {
    // A fresh allowance and deposit each time one is needed: these two are not resumed from the record.
    delete state.steps.demoApprove; delete state.steps.demoDeposit;
    await step('demoApprove', base, 'Allowing the vault to take the USDC', () => base.write.writeContract({ address: USDC, abi: erc20Abi, functionName: 'approve', args: [vault, deposit], account: who }));
    await step('demoDeposit', base, `Depositing ${formatUnits(deposit, 6)} USDC`, () => base.write.writeContract({ ...read, functionName: 'deposit', args: [deposit], account: who }));
  }

  for (const bill of [
    { step: 'demoNow', label: 'Mainnet: paid now', delay: 0, minutes: 5 },
    { step: 'demoTimed', label: 'Mainnet: paid by timer', delay: 360, minutes: 15 },
  ]) {
    const created = await step(bill.step, base, `${bill.label}${bill.delay ? ' (due in 6 minutes)' : ''}`, async () => {
      const now = (await base.read.getBlock()).timestamp;
      return base.write.writeContract({ ...read, functionName: 'createAndApprove', args: [stringToHex(bill.label, { size: 32 }), to, each, 1, 0n, bill.delay ? now + BigInt(bill.delay) : 0n], account: who });
    });
    const receipt = await base.read.getTransactionReceipt({ hash: created.tx });
    const id = parseEventLogs({ abi: vaultAbi, logs: receipt.logs, eventName: 'ObligationCreated' })[0]!.args.id;
    await follow(bill.label, id, receipt.blockNumber, bill.minutes);
  }
  console.log(`\n✓ Both payments are on mainnet, recorded in ${stateFile}`);
}

async function funds() {
  const { automation, controller } = deployed();
  const abi = parseAbi(['function reserves(address) view returns (uint256)', 'function debts(address) view returns (uint256)']);
  const [rr, rd, cr, cd] = await Promise.all([
    reactive.read.readContract({ address: SYSTEM, abi, functionName: 'reserves', args: [automation] }),
    reactive.read.readContract({ address: SYSTEM, abi, functionName: 'debts', args: [automation] }),
    base.read.readContract({ address: PROXY, abi, functionName: 'reserves', args: [controller] }),
    base.read.readContract({ address: PROXY, abi, functionName: 'debts', args: [controller] }),
  ]);
  console.log(`\nAutomation (Reactive)  ${formatEther(rr)} REACT held, ${formatEther(rd)} owed\nCallbacks (Base)       ${formatEther(cr)} ETH held, ${formatEther(cd)} owed`);
}

async function withdraw(owner: Address) {
  const { vault } = deployed();
  const free = await base.read.readContract({ address: vault, abi: vaultAbi, functionName: 'withdrawableBalance', args: [owner] });
  console.log(`\nWithdrawable ${formatUnits(free, 6)} USDC`);
  if (free === 0n) return;
  await ask(`Withdraw ${formatUnits(free, 6)} USDC from the vault to ${owner}?`);
  delete state.steps.withdraw;
  await step('withdraw', base, 'Withdrawing', () => base.write.writeContract({ address: vault, abi: vaultAbi, functionName: 'withdraw', args: [free, owner], account: account! }));
}

function verify() {
  const { vault, automation, controller } = deployed();
  const local = join(homedir(), '.foundry', 'bin', process.platform === 'win32' ? 'forge.exe' : 'forge');
  const forge = existsSync(local) ? local : 'forge';
  for (const [chain, address, name] of [
    [base.chain, vault, 'src/FlowVault.sol:FlowVault'],
    [base.chain, controller, 'src/FlowCallbackController.sol:FlowCallbackController'],
    [reactive.chain, automation, 'src/reactive/FlowReactive.sol:FlowReactive'],
  ] as const) {
    console.log(`\n${name} on ${chain.name}`);
    const run = spawnSync(forge, ['verify-contract', '--verifier', 'sourcify', '--chain-id', String(chain.id), '--rpc-url', chain.rpcUrls.default.http[0]!, '--watch', address, name], { cwd: join(root, 'contracts'), stdio: 'inherit' });
    if (run.status !== 0) { console.log('  verification did not complete; run this command again later'); process.exitCode = 1; }
  }
}

async function run() {
  if (!['check', 'deploy', 'demo', 'verify', 'funds', 'withdraw'].includes(command)) fail(`Unknown command "${command}". Use check, deploy, demo, verify, funds or withdraw.`);
  await preflight();
  if (command === 'check') {
    console.log('\nBase mainnet and Reactive mainnet answer, and the USDC and callback proxy addresses are in place.');
    if (account) await report(account.address);
    else console.log('\nNo wallet yet: add DEPLOYER_PRIVATE_KEY to .env.mainnet to see balances.');
    if (!state.steps.fundCallback) {
      await dryRun();
      console.log(`  Deposits to set aside   ${formatEther(CALLBACK_DEPOSIT)} ETH and ${formatEther(REACTIVE_DEPOSIT + REACTIVE_BALANCE)} REACT`);
    }
    return;
  }
  if (command === 'verify') return verify();
  if (command === 'funds') return funds();
  const owner = account!.address;
  if (command === 'deploy') return deploy(owner);
  if (command === 'demo') return demo(owner);
  return withdraw(owner);
}

await run();
