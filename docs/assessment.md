# FLOW — implementation assessment (26 November 2026)

Submission deadline: 5 December 2026. Nine days remain.

> A planning note written for the first, single-owner design. On 27 November the contracts became one shared vault
> with an account per wallet and repeating payments. The [README](../README.md) describes the current system.

## 1. Existing state

| Component | State |
|---|---|
| Landing page (`web/`) | Ported from the design to Vite + React + TypeScript. Renders; desktop flicker fix awaits visual confirmation. |
| Dashboard (`/app`) | Built from `FLOW App.dc.html`; sign-in page for browser wallets. Vault actions checked on a local chain with a stand-in wallet. |
| Contracts (`contracts/`) | `FlowVault`, `FlowCallbackController`, `FlowReactive` and tests compile with solc 0.8.30 (Forge 1.8.3); 39 local tests pass, including 2 fuzz tests. Deployed to testnet on 27 November (addresses in the README). Local gas peaks: callback 214k (limit 600k), `react` 349k (cap 900k). |
| API, indexer, Neon | Not started. |
| Deployments, transaction evidence | Deployment transactions and one automated testnet payment recorded in the README. |
| Git | Repository initialised, no commits. |

## 2. Reactive environment (verified from official sources)

Reactive has moved to the **Omni** architecture. The older demo repository (`reactive-lib`, ReactVM,
`vmOnly`, `rvmIdOnly`, `emit Callback`) is legacy and is *not* what we build against.

| Item | Value | Source |
|---|---|---|
| Reactive testnet | Lasna, chain ID 5318007, `https://lasna-rpc.rnk.dev/` | dev.reactive.network/reactive-mainnet |
| Explorer | `https://lasna.reactscan.net/` | same |
| System contract | `0x8888888888888888888888888888888888888888` | same |
| Base Sepolia callback proxy | `0x476F44b11F5C942c58f4c8E3d0300E5710743585` | dev.reactive.network/origins-and-destinations |
| Library | `Reactive-Network/reactive-lib-omni`, commit `3ade0dc` (solc ≥ 0.8.29) | GitHub |
| Callback request | `SYSTEM.requestCallbackV_1_0(config)` | dev.reactive.network/reactive-contracts |
| Callback auth | proxy is caller **and** injected first argument equals our reactive contract | dev.reactive.network/callback-contracts |
| Reactive tx gas cap | 900,000 | dev.reactive.network/economy |
| Reactive funding | lREACT; faucet on Base Sepolia `0x2afaFD298b23b62760711756088F75B7409f5967` (`request(address)`, 1 ETH → 100 lREACT, max 5 ETH) | reactive-mainnet |
| Callback funding | Base Sepolia ETH: `depositTo(controller)` on the callback proxy | economy |
| USDC (Base Sepolia) | `0x036CbD53842c5426634e7929541eC2318f3dCF7e` | developers.circle.com |
| USDC faucet | **20 USDC per address per chain every 2 hours** | faucet.circle.com |

Confirmed by read-only calls: both chain IDs, USDC `symbol()` USDC and `decimals()` 6, and code present at
the callback proxy, system contract and faucet addresses. Still unconfirmed: accepted EVM version on Lasna
and actual fees.

## 3. Architecture and responsibilities

| Layer | Responsibility | Authority |
|---|---|---|
| `FlowVault` (Base) | Custody, reserve, obligations, priority check, settlement | Financial truth |
| `FlowReactive` (Lasna) | Mirror from logs, select candidate, one request in flight, request callback | Automation only |
| `FlowCallbackController` (Base) | Authenticate callback, ask vault to settle, log rejections | No funds authority |
| Indexer (Node worker) | Base + Lasna logs → Neon, checkpoints, reconciliation | Read model |
| API (Fastify) | SIWE sessions, workspaces, dashboard queries | Application data |
| Web (React) | Wallet transactions signed by the user; reads chain for money values | Presentation |

### Design decisions

- **Priority:** the vault pays the highest-priority obligation *that fits* (then oldest approval).
  Larger ones that do not fit are deferred, not blocking. This follows the TRD ("highest-priority eligible").
- **One settlement at a time:** each `PaymentExecuted` log triggers the next evaluation.
- **Events carry the vault balance**, because Reactive cannot read Base state.
- **Rejections are logged, not reverted**, so Reactive can free its slot. It re-evaluates only if the vault
  changed while the request was pending (no retry loops).
- **Recovery:** `requestEvaluation()` (owner) resyncs after a lost callback; unanswered requests also expire
  after 300 Reactive blocks. Both still pass every vault check.
- **Bound:** at most 20 approved obligations.
- **Evidence:** `FlowReactive.Evaluated(originTxHash, selectedId, available, deferred)` links each origin
  transaction to the Reactive transaction that processed it.

### Deviations from the TRD

| TRD | Implemented | Reason |
|---|---|---|
| `string reference` | `bytes32 ref` | `reference` is a reserved word in Solidity. |
| Separate `reactive/` project | One Foundry project, `src/reactive/` | Shared interface and end-to-end tests. |
| `apps/web` layout | `web/` for now | Move into a workspace when the API is added. |
| R3F / Tailwind everywhere | Landing keeps plain three.js and the design's own styles | Fidelity to the approved design. |

### Known limitations

- If a USDC transfer to the top candidate always fails (for example a blocked recipient), lower items wait
  until the owner cancels it.
- Obligations approved before `FlowReactive` is deployed are not mirrored. Deploy first, then approve.
- Plain USDC transfers to the vault are seen only after the next vault event.

## 4. Database (Neon)

Tables as in the TRD: `users`, `wallets`, `workspaces`, `workspace_members`, `vaults`, `obligations`,
`chain_events` (unique on chain, tx hash, log index), `transactions`, `automation_events`,
`notification_preferences`, plus `indexer_checkpoints`. Amounts stored as exact integers.
Drizzle migrations; pooled connection for the API, direct connection for migrations and the worker.

## 5. Environment variables

See `.env.example`. Secrets stay in `.env` (git-ignored).

## 6. Deployment order

1. `FlowVault(usdc, owner)` on Base Sepolia.
2. `FlowReactive(84532, vault)` on Lasna, with lREACT value.
3. `FlowCallbackController(proxy, reactive, vault)` on Base Sepolia, with ETH value.
4. `reactive.setController(controller)`; `vault.setCallbackController(controller)`.
5. Fund: `depositTo(reactive)` on the system contract; `depositTo(controller)` on the callback proxy.
6. Smoke test with a tiny obligation, then the canonical scenario.

## 7. Highest risks

1. **Omni is new.** The library has two commits and no official Omni demo. A smoke test on Lasna comes first.
2. **USDC faucet limit.** The canonical scenario needs 750 USDC of deposits; the faucet gives 20 per 2 hours.
   Proposal: run it at 1/100 scale with official USDC (7.50 USDC of deposits; same logic and ratios).
3. **Funding dependencies** on the owner's testnet wallet (Base Sepolia ETH, lREACT, USDC).
4. **Schedule:** frontend, API and indexer are all still ahead.

## 8. Testing

Foundry unit, fuzz and local-loop tests (the loop uses a mock system contract and is *not* on-chain
evidence); testnet smoke and canonical scenario with recorded hashes; API and indexer integration tests;
Playwright checks for wallet states and layout.

## 9. Revised schedule

| Date | Deliverable |
|---|---|
| 26 Nov | Contracts and tests compiling and passing (done) |
| 27 Nov | Deploy; real Reactive → Base settlement (**gate: nothing else proceeds until this works**) |
| 28 Nov | Canonical scenario with all hashes |
| 29 Nov | Neon, API, indexer |
| 30 Nov – 1 Dec | Dashboard: vault, obligations, automation, activity |
| 2 Dec | Landing finishing and integration |
| 3 Dec | Full integration testing, hosting |
| 4 Dec | README, evidence, demo video, submit |
| 5 Dec | Buffer |
