# FLOW — Autonomous Cashflow Engine

**Your money has a job. Make sure it gets done.**

[![CI](https://github.com/nofazechris/flow/actions/workflows/ci.yml/badge.svg)](https://github.com/nofazechris/flow/actions/workflows/ci.yml)

FLOW is a shared USDC vault where each wallet keeps its own account. You set a protected reserve and approve what
you owe, once or repeating. FLOW then pays by itself, in priority order, as soon as a payment is due and the money
allows. [Reactive Network](https://reactive.network) watches the vault, keeps time and requests each payment
on-chain, so no server or bot holds a key or decides who gets paid.

Reactive Omni Buildathon 2026 · track **Set It and Forget It** · Base and Reactive Network, mainnet and testnet

## Status

| | |
|---|---|
| Contracts | Many users and repeating payments; 62 local Foundry tests pass, including 2 fuzz tests |
| Web app | Landing page and dashboard built; checked on a local chain with a stand-in for Reactive |
| Mainnet | Contracts deployed, source verified and two automated payments made on 28 November 2026, as a small demonstration — see [Evidence](#evidence) |
| Testnet deployment of this version | Deployed and linked on 28 November 2026 — see [Evidence](#evidence) |
| Testnet evidence of an automated payment | Ran on 28 November 2026, set off by a vault event and by Reactive's timer — see [Evidence](#evidence) |
| Hosted app | [flow-eta-orcin.vercel.app](https://flow-eta-orcin.vercel.app/) |
| Demo video | [Watch on YouTube](https://www.youtube.com/watch?v=Aibrm35rAGk) (under 3 minutes). Its app footage was recorded on a local test chain; the mainnet proof is under [Evidence](#evidence) |

The local tests replace Reactive Network with a stand-in. They show how the contracts behave together; they are
**not** proof of Reactive execution.

## The problem

Anyone who pays suppliers, contractors or bills from money that arrives irregularly has to keep checking: *has
enough come in, is anything due, who should be paid first, and will paying them eat into what I must keep?* FLOW
turns those answers into rules that a contract enforces:

1. Keep at least this much in my account (the **protected reserve**).
2. Pay only obligations I have **approved**, to the recipients and amounts I set.
3. Pay one time or **repeating**, from the date I choose.
4. Pay the **highest-priority obligation that is due and fits** above the reserve.
5. **Defer** whatever does not fit and try again when something changes. Never pay part of an amount.

### Example

| Step | Account balance | What happens |
|---|---|---|
| Start: reserve $300, supplier A $250 (high), contractor B $180 (medium) | $100 | Both deferred |
| Deposit $450 | $550 | A is paid → $300. B would break the reserve, so it waits |
| Deposit $200 | $500 | B is paid → **$320** |

This scenario is a contract test (`test_canonicalScenario`).

## How it works

```mermaid
sequenceDiagram
    actor User
    participant Vault as FlowVault (Base Sepolia)
    participant Reactive as FlowReactive (Reactive Lasna)
    participant Proxy as Reactive callback proxy (Base Sepolia)
    participant Controller as FlowCallbackController (Base Sepolia)

    User->>Vault: approve an obligation, deposit USDC
    Vault-->>Reactive: events (with the account's new balance)
    Note over Reactive: for later due dates, listen to Reactive's timer
    Reactive->>Reactive: pick the account's next obligation that is due and fits
    Reactive->>Proxy: request callback
    Proxy->>Controller: settle(reactive contract, obligation id)
    Controller->>Vault: executeObligation(id)
    Vault->>Vault: re-check every rule
    Vault-->>Reactive: PaymentExecuted event, which starts the next evaluation
```

| Contract | Chain | Role |
|---|---|---|
| [`FlowVault`](contracts/src/FlowVault.sol) | Base Sepolia | Holds everyone's USDC in separate accounts, with their reserves and obligations. The only contract that moves funds |
| [`FlowReactive`](contracts/src/reactive/FlowReactive.sol) | Reactive Lasna | Mirrors every account from the vault's events, keeps time, chooses the next obligation, requests settlement |
| [`FlowCallbackController`](contracts/src/FlowCallbackController.sol) | Base Sepolia | Authenticates the callback and asks the vault to settle. Has no authority over funds |

One deployment serves every user. There is nothing for a user to deploy: they connect a wallet and use it.

### What Reactive does here

Reactive is the part that makes FLOW "set and forget". `FlowReactive` is built for Reactive **Omni**
([`reactive-lib-omni`](https://github.com/Reactive-Network/reactive-lib-omni)):

- **Subscribes** to eight vault events (`Deposited`, `Withdrawn`, `ReserveUpdated`, `ObligationApproved`,
  `ObligationCancelled`, `PaymentExecuted`, `AutomationPaused`, `EvaluationRequested`) and to the controller's
  `SettlementRejected`. One set of subscriptions covers every account.
- **Decides** on the Reactive chain which obligation of an account is next. Vault events carry the balance,
  because a reactive contract cannot read Base state.
- **Keeps time.** For a future or repeating payment it subscribes to Reactive's timer events while something is
  waiting, and unsubscribes when nothing is. It chooses the slowest timer (every 10,000, 1,000 or 100 blocks)
  that still ticks before the next due date, so that waiting costs little.
- **Calls back** with `requestCallbackV_1_0`, with at most one request outstanding per account, so one person's
  payments happen in order and nobody else waits for them. Each `PaymentExecuted` event triggers the next
  evaluation, so one deposit can settle several.
- **Leaves a trail:** `Evaluated(account, originTxHash, selectedId, availableCapital, deferredCount)` links every
  vault transaction, or timer tick, to the Reactive transaction that processed it.

## Safety rules

The vault does not trust the automation. `executeObligation` reverts unless **all** of these hold:

- the caller is the configured callback controller;
- the account has not paused automation;
- the obligation is approved, not cancelled and, if one time, not already paid;
- the payment is due;
- the account's balance after payment is still at or above its protected reserve;
- it is the obligation the vault itself computes as next for that account.

The controller adds two checks of its own: the caller must be Reactive's callback proxy, and the sender the proxy
reports must be this deployment's `FlowReactive`. A payment the vault refuses is logged as `SettlementRejected`
and moves no money.

**Accounts are separate.** Only you can create, approve or cancel your obligations, change your reserve, pause, or
withdraw, and you can withdraw only what is neither reserved nor committed to approved obligations. Others can pay
money *into* your account (`depositFor`) but cannot take it out. Whoever deploys the contracts can do one thing,
once: name the callback controller. They cannot move anyone's money.

If an update is lost, `requestEvaluation()` resyncs your account. A request left unanswered for more than 300
Reactive blocks can also be sent again when the next event arrives.

### Known limitations

- These contracts are **not audited**. The mainnet deployment is a small demonstration using the owner's own
  money: do not put funds you care about into it.
- The deployer pays Reactive's fees for everyone. If that deposit runs out, payments stop until it is topped up
  (`npm run deploy -- topup`). Nothing limits how much automation one user can consume.
- Timed payments are requested up to about two minutes after they fall due, and longer if several accounts fall
  due together: each timer tick serves one account.
- The timer watches at most 40 waiting obligations across all users. Beyond that, a due payment is made at the
  account's next event, such as a deposit.
- A repeating obligation owes every period. After a gap, the missed payments settle one after another.
- Waiting costs timer fees, so very short repeat periods use the deposit quickly.
- At most 20 obligations can be approved per account.
- A smaller, lower-priority obligation can be paid while a larger, higher-priority one waits for funds.
- If paying the next obligation always fails (for example a recipient blocked by the token), the ones behind it
  wait until it is cancelled.
- USDC transferred straight to the vault, without `deposit` or `depositFor`, is not credited and cannot be
  recovered.
- There is no backend yet: the web app reads both chains directly through public RPC endpoints.

## Evidence

### Mainnet

Deployed on 28 November 2026 on Base and Reactive Network mainnet, with real USDC. The source of all three contracts
is verified on [Sourcify](https://sourcify.dev) (exact match). The web app opens on this deployment and has a switch to
the testnet one.

| Contract | Chain | Address |
|---|---|---|
| FlowVault | Base | [`0x6f6eabdb77ae4434cb58b94c19e0e758993d2525`](https://basescan.org/address/0x6f6eabdb77ae4434cb58b94c19e0e758993d2525) |
| FlowCallbackController | Base | [`0x90278935f9db7013b9e9ce4301c59db4e1296275`](https://basescan.org/address/0x90278935f9db7013b9e9ce4301c59db4e1296275) |
| FlowReactive | Reactive | `0xb73c2258cc76157e5de535c0e7ed5549a6eb0a62` |

The FlowReactive address equals that of the first testnet version below because the same wallet deployed both, on
different chains.

Two payments of 0.05 USDC were then made, both to the owner's own wallet:

- **Set off by the approval:** approved at 15:51:08 UTC and paid at 15:51:10 UTC.
- **Set off by Reactive's timer:** due at 15:57:21 UTC, with no further transaction from the owner. A timer tick at
  15:57:57 UTC made FlowReactive request it, and it was paid at 15:57:59 UTC.

| Item | Chain | Transaction hash |
|---|---|---|
| Create and approve the first obligation (**origin**) | Base | [`0x9e8eadb9fb0070457db71f903c9ed6001b54db80e06ab46dc5276b563feb8aa6`](https://basescan.org/tx/0x9e8eadb9fb0070457db71f903c9ed6001b54db80e06ab46dc5276b563feb8aa6) |
| **Reactive transaction** (requests the callback) | Reactive | `0xea61ebe7381ddde027c0c8be8d6faf773b67907a8dadd23272faa98ff3f249a4` |
| **Callback transaction** (vault pays) | Base | [`0x64a11dbc8f2c0e3ef54be15cbf8112f13605e98feb484b70c8cea4b804d2bdaa`](https://basescan.org/tx/0x64a11dbc8f2c0e3ef54be15cbf8112f13605e98feb484b70c8cea4b804d2bdaa) |
| Create and approve the dated obligation | Base | [`0xdac277b4ac2eff13113fbb3f961c3ee44026e246e2013c4a412e2aae5582f800`](https://basescan.org/tx/0xdac277b4ac2eff13113fbb3f961c3ee44026e246e2013c4a412e2aae5582f800) |
| **Timer tick** (origin of the second payment) | Reactive | `0xd8e3ab0c1c2e85f1941dbf877d95daa93feffc3f8e49b4fb3135f15cc1159e25` |
| **Reactive transaction** (requests the callback) | Reactive | `0x321060794f899aca7e20d87a06215a4c0492379bd049a72a94fc943518c36bcb` |
| **Callback transaction** (vault pays) | Base | [`0xe45f1d8830caac36ebe79123f90e2e0ca50e592dae250837ca8f6bb6a18779d1`](https://basescan.org/tx/0xe45f1d8830caac36ebe79123f90e2e0ca50e592dae250837ca8f6bb6a18779d1) |

| Setup | Chain | Transaction hash |
|---|---|---|
| FlowVault deployment | Base | [`0x90496d744d6674e16a2e98f5ed5fef170eedb858004519d2596d01b885f5ef86`](https://basescan.org/tx/0x90496d744d6674e16a2e98f5ed5fef170eedb858004519d2596d01b885f5ef86) |
| FlowReactive deployment (subscribes to the vault) | Reactive | `0x635bf9751d434176713d920dd9edfce48234b9ca697b4ba2c37f4d79bd2a5893` |
| FlowCallbackController deployment | Base | [`0xd3804643fa8a66b884072ba7b37ca336daab5dbdef579bbf3ecc23263e4beb9a`](https://basescan.org/tx/0xd3804643fa8a66b884072ba7b37ca336daab5dbdef579bbf3ecc23263e4beb9a) |
| Link FlowReactive to the controller | Reactive | `0x580c2175227712b384dac41e7c952fe8611ebd5024fba8e88f24a0864ec00156` |
| Authorise the controller on the vault | Base | [`0xb5670488848e19512c068fe1fe8672fff5c10fd13df3090cbceb6cfed76fabb8`](https://basescan.org/tx/0xb5670488848e19512c068fe1fe8672fff5c10fd13df3090cbceb6cfed76fabb8) |
| Fund Reactive execution (20 REACT) | Reactive | `0x1b5673bb7bbb586b78307480314541fd98ade7a9c04f51d990b43a53ea83a2a5` |
| Fund callbacks (0.0003 ETH) | Base | [`0x962ac7b60c70a6843c723bdac962709366a4e2b3351f9277c5ae83cf1b7fdaca`](https://basescan.org/tx/0x962ac7b60c70a6843c723bdac962709366a4e2b3351f9277c5ae83cf1b7fdaca) |
| Deposit of 0.10 USDC | Base | [`0x879b3b1757ce906e7f5572fd4b942a843a40e30bc27f5a94ba34b73d5198fd5e`](https://basescan.org/tx/0x879b3b1757ce906e7f5572fd4b942a843a40e30bc27f5a94ba34b73d5198fd5e) |

For the two payments, about 0.2 REACT and 0.000003 ETH had been taken from the automation deposits.

### Testnet: this version

Deployed on 28 November 2026. The first automated payment ran the same day: with 20 USDC deposited and a reserve of
5 USDC, the owner created and approved a monthly obligation of 2 USDC in one transaction. FlowReactive requested its
settlement, and the vault paid it through Reactive's callback proxy; the approval and the payment carry the same
Base Sepolia block time, 10:05:21 UTC. FlowReactive then subscribed to its timer for the next period. The recipient
in these tests was the owner's own wallet.

| Item | Chain | Address or transaction hash |
|---|---|---|
| FlowVault | Base Sepolia | [`0xd91fccc39cd2af69485e84ad7faad69b6b178ef8`](https://sepolia.basescan.org/address/0xd91fccc39cd2af69485e84ad7faad69b6b178ef8) |
| FlowCallbackController | Base Sepolia | [`0x1b18ae9e83b63030a427e0457070b3af56d5873f`](https://sepolia.basescan.org/address/0x1b18ae9e83b63030a427e0457070b3af56d5873f) |
| FlowReactive | Reactive Lasna | `0xb7d48dccec33299aecc0e78ea862b3334d551c1e` |
| FlowVault deployment | Base Sepolia | `0x5dbb60ab51400a47ac36f9a59011d2f5771fe6d8c4c1ead1db8bd13eb044093f` |
| FlowReactive deployment (subscribes to the vault) | Reactive Lasna | `0x3b8bb5fd12fe8c19e9f746b439a0e626fd5311f8aa2712f9168ef3f3755dd604` |
| FlowCallbackController deployment | Base Sepolia | `0x64a123d64f9d01e0e231eb69c9b28aec0ed55d029751f7007c5c26b7c06f0143` |
| Link FlowReactive to the controller | Reactive Lasna | `0x1ad11cdda7dc8e7678a994c7cdccebe8b677f7881732dcee5240e71642b6313c` |
| Authorise the controller on the vault | Base Sepolia | `0x775b3f1376b01222d68d89f1398e8494e555551e218ca19a91b443536dc4af07` |
| Fund Reactive execution | Reactive Lasna | `0x9db9cdeaadf0d0c43e8ba5637109bff6da5b07bd243e702feb255695cdfb6547` |
| Fund callbacks | Base Sepolia | `0xcfe1105315fd7f17d36b0718e37aa9cb6c6e1ffab91d7f890df1e8a3fd22f4d9` |
| Deposit of 20 USDC | Base Sepolia | [`0x9e8c5d3b7c516fad739467943871e65349ddbd08d64ab145b5aa019da085a693`](https://sepolia.basescan.org/tx/0x9e8c5d3b7c516fad739467943871e65349ddbd08d64ab145b5aa019da085a693) |
| **Origin transaction** (create and approve) | Base Sepolia | [`0xc6e909ed3d1faa1bf2acbaddb05462157ddee7dd0cf8707c93c3d4c91630f8ff`](https://sepolia.basescan.org/tx/0xc6e909ed3d1faa1bf2acbaddb05462157ddee7dd0cf8707c93c3d4c91630f8ff) |
| **Reactive transaction** (decides and requests the callback) | Reactive Lasna | `0xd06676ba2a6860e58e74755d32de4b0e483d1012da697048fa704f14797a695e` |
| **Callback transaction** (vault pays) | Base Sepolia | [`0x8912bae7cea785ab4017762e72acc0d06d566c2f097cc08217cb54bbe1b97911`](https://sepolia.basescan.org/tx/0x8912bae7cea785ab4017762e72acc0d06d566c2f097cc08217cb54bbe1b97911) |
| Reactive subscribes to its timer after the payment | Reactive Lasna | `0x23ecca40f951e71d21754b0d41d8277c81ff620e5b33914c85b88aa436c0603f` |

#### Paid by the timer

The same day, a 0.05 USDC obligation repeating every 5 minutes was created and approved. Its first payment followed
the approval. The second fell due at 10:35:11 UTC and was paid at 10:36:48 UTC with no transaction from the owner:
a tick of Reactive's timer made FlowReactive request it, and the vault paid it.

| Item | Chain | Transaction hash |
|---|---|---|
| Create and approve the repeating obligation | Base Sepolia | [`0xbdd10a151e9a8383103071012562f8b9b898c58e3fc21a1de558dafb1fb3a04d`](https://sepolia.basescan.org/tx/0xbdd10a151e9a8383103071012562f8b9b898c58e3fc21a1de558dafb1fb3a04d) |
| First payment (after the approval) | Base Sepolia | [`0x35497e96f608bec73228ad4082bf17f694f6e4aa6f80cef9f8774b4463838c74`](https://sepolia.basescan.org/tx/0x35497e96f608bec73228ad4082bf17f694f6e4aa6f80cef9f8774b4463838c74) |
| Reactive subscribes to the shorter timer | Reactive Lasna | `0x8a76b63618bf71c57026647ee8231860d1e711e0e226765dd370e3ba76d93b0a` |
| **Timer tick** (the origin of the second payment) | Reactive Lasna | `0xeadaf7d3352c1be223aee03ce3853390248927f9c32625a680585a521510cb74` |
| **Reactive transaction** (requests the callback) | Reactive Lasna | `0xa5ba1d7fc9b66da100c2a27ee08343c8dd9c25a48c2e2c4911d61d96255b36d7` |
| **Callback transaction** (vault pays) | Base Sepolia | [`0x08b2f3e5c079bc584821918ebffffbd9e6e77c9bc4a40322291f412bbe345f3c`](https://sepolia.basescan.org/tx/0x08b2f3e5c079bc584821918ebffffbd9e6e77c9bc4a40322291f412bbe345f3c) |

### First version (single owner)

An earlier version with one vault per owner and one-time payments was deployed and run on 27 November 2026. A
20 USDC deposit confirmed at 13:14:26 UTC, FlowReactive requested the settlement of a 0.10 USDC obligation, and
the vault paid it at 13:14:28 UTC through Reactive's callback proxy. The recipient was the owner's own wallet.
These addresses do **not** run the code in `contracts/src` today.

| Item | Chain | Address or transaction hash |
|---|---|---|
| FlowVault | Base Sepolia | [`0xc9be1e82398bdcbfaa99b2a6a10ed4da441497ee`](https://sepolia.basescan.org/address/0xc9be1e82398bdcbfaa99b2a6a10ed4da441497ee) |
| FlowCallbackController | Base Sepolia | [`0x7cb6d30e16debd6357672a4f1328416ffce2ec5b`](https://sepolia.basescan.org/address/0x7cb6d30e16debd6357672a4f1328416ffce2ec5b) |
| FlowReactive | Reactive Lasna | `0xb73c2258cc76157e5de535c0e7ed5549a6eb0a62` |
| Origin transaction (deposit) | Base Sepolia | [`0x1b29d995c8bcc43ee7d9f3913ddd51fba794469524e944c2c089401f4b06f661`](https://sepolia.basescan.org/tx/0x1b29d995c8bcc43ee7d9f3913ddd51fba794469524e944c2c089401f4b06f661) |
| Reactive transaction | Reactive Lasna | `0xc864bfb345211334984f2863de90ff3451877a691774417d467bfe5d2175c4e8` |
| Callback transaction (settlement) | Base Sepolia | [`0x05564d7e188eea0ae9aec4edd37ca046da743f10d99705e4ee51199df5d3b2ed`](https://sepolia.basescan.org/tx/0x05564d7e188eea0ae9aec4edd37ca046da743f10d99705e4ee51199df5d3b2ed) |

## Run it

### Requirements

- Node.js 24 (tested with 24.15)
- [Foundry](https://getfoundry.sh) (tested with 1.8.3)
- Git

### Get the code and test the contracts

```bash
git clone --recurse-submodules https://github.com/nofazechris/flow.git flow
cd flow/contracts
forge build
forge test
```

Build the contracts before running the local chain or the deploy script: both read the compiled files.

### Web app

```bash
cd ../web
npm install
npm run dev
```

Open http://localhost:5180. The landing page is at `/` and the dashboard at `/app`, which first asks you to
connect a browser wallet such as MetaMask, Phantom or Rabby. It opens on the **mainnet** deployment, which uses real
USDC; a switch (or adding `?network=testnet` to the address) changes to the testnet one. Both are listed under
[Evidence](#evidence), and no settings are needed.

### Try the dashboard on a local chain

This needs no testnet funds. In one terminal, inside `web`:

```bash
npm run chain
```

In a second terminal, inside `web`:

```bash
npm run dev:local
```

The first command starts Anvil, deploys the vault with a test token and creates the example's starting state for
Anvil's first development account. To see that account, connect a wallet to `http://127.0.0.1:8545` (chain ID
31337) with that account, whose key Anvil publishes for local use only. Never send real funds to it.

Reactive Network does not exist on a local chain, so nothing is paid automatically. To stand in for the
callback, deposit enough in the app, then call the vault from Anvil's second account, using the vault address
printed by `npm run chain` and the obligation id:

```bash
cast send <vault-address> "executeObligation(uint256)" 1 --from 0x70997970C51812dc3A010C7d01b50e0d17dc79C8 --unlocked --rpc-url http://127.0.0.1:8545
```

## Deploy to the testnets

Use a **new wallet that holds only test funds**.

1. From the repository root, create your settings file and put the test wallet's private key after
   `DEPLOYER_PRIVATE_KEY=`. Git ignores `.env`; never commit it or share it.

   ```bash
   cp .env.example .env
   ```

2. Get Base Sepolia ETH ([faucet list](https://docs.base.org/chain/network-faucets)) and test USDC
   ([Circle faucet](https://faucet.circle.com)).

3. From `web`, check what is still missing. This only reads balances:

   ```bash
   npm run deploy -- check
   ```

4. Swap some test ETH for the Reactive test token (lREACT):

   ```bash
   npm run deploy -- faucet
   ```

5. Deploy, link and fund the three contracts:

   ```bash
   npm run deploy
   ```

6. Open the dashboard against the deployment:

   ```bash
   npm run dev:testnet
   ```

Commands that send transactions ask you to type `yes` first. The script refuses any chain other than Base Sepolia
(84532) and Reactive Lasna (5318007), never prints the key, and records progress in
`deployments/base-sepolia-v2.json`, so an interrupted run can be started again. With the default amounts it expects
roughly 0.062 Base Sepolia ETH, including the swap; these are estimates. The amounts can be changed in `.env` with
`FAUCET_CONVERT_ETH`, `REACTIVE_CONTRACT_BALANCE`, `REACTIVE_DEPOSIT` and `CALLBACK_DEPOSIT_ETH`.

### Keeping it running

```bash
npm run deploy -- funds        # what is left for reactions and callbacks
npm run deploy -- topup 0.5    # add lREACT to the automation's deposit
```

### Run the example on testnet

Circle's faucet is rate limited, so run the example at **1/100 scale**, which needs 7.50 USDC in total.

1. Set the reserve to 3.00 and deposit 1.00.
2. Create and approve A (2.50, high) and B (1.80, medium).
3. Deposit 4.50. A should be paid.
4. Deposit 2.00. B should be paid, leaving 3.20.
5. For a repeating payment, create one with a small amount that repeats every 5 minutes, watch it pay twice, then
   cancel it.
6. Record the transaction hashes in [Evidence](#evidence).

### Network settings

| Setting | Value |
|---|---|
| Base Sepolia callback proxy | `0x476F44b11F5C942c58f4c8E3d0300E5710743585` |
| Base Sepolia USDC | `0x036CbD53842c5426634e7929541eC2318f3dCF7e` |
| Reactive Lasna RPC | `https://lasna-rpc.rnk.dev/` |
| Reactive system contract | `0x8888888888888888888888888888888888888888` |
| Reactive timer events | `0x0000000000000000000000000000000000fffFfF` |

Sources: [Reactive documentation](https://dev.reactive.network) and
[Circle](https://developers.circle.com/stablecoins/usdc-contract-addresses).

### Hosting the web app

The app is a static site. On [Vercel](https://vercel.com), import the repository and set **Root Directory** to
`web`; `web/vercel.json` already routes `/app` and every path under it. No secrets are needed.

The public contract addresses of both deployments are in
[`web/src/dashboard/config.ts`](web/src/dashboard/config.ts), so a build needs no environment variables. After
deploying your own contracts, change them there. There is no backend or API: the app reads both chains directly.
On another host, run `npm run build`, serve `web/dist`, and send `/app` and the paths under it to `index.html`.

## Deploy to mainnet

This spends real money, and the contracts are not audited. Use a **new wallet holding only what you are prepared to
lose**. It needs a little ETH and USDC on Base and about 22 REACT on Reactive Network.

Put that wallet's key in `.env.mainnet` at the repository root, as `DEPLOYER_PRIVATE_KEY=`. Git ignores the file.
Then, from `web`:

```bash
npm run mainnet -- check      # balances and a dry run; sends nothing
npm run mainnet -- deploy     # deploy, link and fund
npm run mainnet -- verify     # publish the source to Sourcify
npm run mainnet -- demo       # two payments of 0.05 USDC: one at once, one by the timer
npm run mainnet -- funds      # what is left for reactions and callbacks
npm run mainnet -- withdraw   # return unused USDC from the vault
```

Commands that send transactions ask you to type `mainnet` first. The script is limited to Base (8453) and Reactive
(1597), caps the deposits it will make, and records progress in `deployments/base-mainnet.json`.

## Project layout

```text
contracts/          Foundry project
  src/              FlowVault, FlowCallbackController, interfaces
  src/reactive/     FlowReactive
  test/             unit, fuzz and end-to-end tests with a local stand-in for Reactive
web/                Vite, React and TypeScript
  src/landing/      scroll-driven landing page (three.js)
  src/dashboard/    sign-in, vault, obligations, automation, activity, reports
  scripts/          local chain, testnet and mainnet deployment
docs/               implementation assessment and design notes
```

Built with Solidity, OpenZeppelin, Foundry, React, TypeScript, Vite, wagmi, viem and three.js.

AI tools helped write this project. No AI model runs inside it: every payment decision is deterministic Solidity.

## License

FLOW is released under the [MIT License](LICENSE). The libraries in `contracts/lib` are Git submodules and are
not covered by it: each keeps its own terms. At the pinned commit, the source files of `reactive-lib-omni` are
marked `UNLICENSED`.
