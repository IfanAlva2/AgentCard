# AgentCard — a corporate card for AI agents, on Stellar

**Live demo (Stellar testnet): https://agentcard-production-cfc12507.up.railway.app**

AI agents increasingly need to pay for things — data, APIs, subscriptions,
compute. Giving an agent a raw wallet key means it can spend everything.
AgentCard gives each agent a *card* instead: a per-agent budget enforced by
a Soroban smart account, where small payments execute automatically and
large payments stop in a human approval queue. The rules are enforced
on-chain, not by a server the agent could bypass.

Built for **Stellar Hacks: Full Orbit** (DoraHacks). Uses two of the
required Stellar features: **Smart Accounts** and **Stablecoins** (Circle
USDC on testnet).

## Try it (30 seconds)

1. Open the live demo and tap **Try / Get AgentCard**.
2. You get your own demo account — your own smart account on testnet,
   funded with 80 demo USDC, three agents with their own caps
   (Research 30, Shopping 10, Ops 100 USDC) and an approval threshold
   of 25 USDC. No wallet, no sign-up, nothing shared with other visitors.
3. Pay a small amount as an agent — it executes instantly. Pay above the
   threshold — it lands in your approval queue as a floating card;
   approve and it pays, reject and it never happens. Try to overspend a
   cap — the contract rejects it.
4. Every transaction links to stellar.expert. Caps and the approval
   threshold are customizable in Settings, written on-chain.

## How it works

```
┌─────────────┐   per-agent context rule    ┌──────────────────────┐
│  AI agent   │ ───────────────────────────▶│  Smart account       │
│  (signer)   │   cap + approval policy     │  (treasury, USDC)    │
└─────────────┘                             └──────────┬───────────┘
                                                       │ transfer
        ┌──────────────────┐    approve / reject       ▼
        │  Human owner     │ ───────────────▶  ┌──────────────────┐
        │  (dashboard)     │                   │  Merchant / API  │
        └──────────────────┘                   └──────────────────┘
```

- **Smart account** (OpenZeppelin stellar-accounts): one treasury, one
  context rule per agent. Each rule carries two policies:
  - **Spending-limit policy** — per-agent cap per period. Overspend is
    rejected by the contract, whoever asks.
  - **Approval policy** (this repo, `contracts/approval-policy`) — a
    transfer above the threshold is rejected by `enforce` unless an
    APPROVED queue request matches exactly (account, rule, recipient,
    amount). The match is consumed, so one approval = one payment.
    Only the owner can approve/reject or change the threshold.
- **Dashboard** (`dashboard/`) — multi-page web app (landing, dashboard,
  card info, history, settings). Each visitor is provisioned their own
  testnet smart account server-side; demo keys never reach the browser
  and are stored encrypted at rest so a server restart keeps the
  account. A monitored USDC pool refills early from friendbot → SDEX so
  provisioning does not run dry during judging.
- **Honest boundaries**: this is a testnet demo. Visitors do not connect
  their own wallet yet, the merchant is a demo recipient, and the "pay"
  button simulates the agent (in production the agent calls an API).
  `request_payment` can be called by anyone — it moves no funds; the
  gate is owner approval plus exact-match consumption.

## Live testnet deployment

| Piece | Address |
|---|---|
| Approval policy (v2, owner `set_threshold`) | `CCNLC7Y6LJKECTOASCJBDWGZWTPANNUWYWG7QJV64HF7R7I3CDL3QJ2H` |
| Spending-limit policy (OZ) | `CASYN52FT3YURHLLMGPU53TL2EE3N7GPH47334X6U5YCY6XULSRJBUI3` |
| Ed25519 verifier (OZ) | `CCRDGPXEMUYMJF23MLDO3L64MPRD3BOMPQSYCQONTZCGZ2HVVLVMR76D` |
| Smart-account wasm hash | `6af003a99160f325f78cc3e6a9db6d5223157da7d503e8f1feca902c39bc5525` |
| USDC (Circle testnet SAC) | `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` |

Full stage-by-stage proof with transaction hashes:
[docs/TESTNET-PROOF.md](docs/TESTNET-PROOF.md).

## Run it yourself

```bash
cd dashboard
npm install
FEE_SECRET=S...testnet-secret... npm start   # http://localhost:8080
```

- `FEE_SECRET` is a **testnet** account that funds demo treasuries; give
  it a USDC trustline and some testnet XLM (friendbot) — the server
  buys demo USDC on SDEX and refills the pool automatically. Without
  it, the dashboard serves the labelled example state only.
- All env vars are documented in [.env.example](.env.example). No secret
  values are in this repo.
- Demo sessions persist encrypted (AES-256-GCM) at `SESSION_STORE_PATH`;
  point it at a persistent volume in production.

## Contracts

`contracts/approval-policy` is the custom policy contract (Rust/Soroban)
with unit tests covering install, below-threshold rejection,
approve → exact-match consumption (once), wrong amount/recipient,
reject → never payable, and owner `set_threshold`.

```bash
cd contracts/approval-policy
cargo test
```

It builds against OpenZeppelin
[stellar-contracts](https://github.com/OpenZeppelin/stellar-contracts)
(`stellar-accounts`); the spending-limit policy, verifier and smart
account are upstream examples from the same repo.

**Testnet reset insurance:** testnet wipes contracts periodically. After
rebuilding the wasms, one command re-deploys everything and prints the
env vars to set on the dashboard:

```bash
FEE_SECRET=S... WASM_DIR=/path/to/wasm/release node scripts/redeploy-testnet.mjs
```

## Why this, why Stellar

Teams running many agents need budgets, audit trails, and a human in the
loop for large spend — the same controls corporate cards give employees.
Allowance-only tools stop at a hard cap; AgentCard adds the approval
workflow and a dashboard anyone can try. Stellar fits: cheap, fast
stablecoin payments and smart accounts with policy-based authorization.

Business model (roadmap, not a claim): a small per-transaction fee and/or
per-team subscription once real agents pay real services.

## Roadmap

- **Now — testnet hackathon:** proven caps, multi-agent treasury,
  on-chain approval queue, per-visitor demo dashboard.
- **Next:** connect your own wallet (Freighter), an agent API so agents
  pay programmatically instead of via demo buttons, approval
  notifications, audit receipts/CSV export.
- **Later — mainnet:** a separate, deliberate decision. Real funds mean
  audits, custody design, and payments regulation; that step happens
  only with evidence of real demand, not by default.

## License

Apache-2.0. Testnet demo — do not use these keys or this session store
with mainnet funds.
