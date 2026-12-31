# AgentCard — a corporate card for AI agents, on Stellar

**Live demo (Stellar testnet): https://agentcard-production-cfc12507.up.railway.app**

AgentCard is a shared USDC budget for a team of AI agents on Stellar,
not an agent itself. One Soroban smart account holds the pool; each
connected agent spends within its own contract-enforced cap, everyday
payments settle automatically, and payments above the owner's threshold
wait in an on-chain approval queue until a human approves that exact
payment.

Teams use it to let agents pay for data, APIs, subscriptions, and
operational services from one budget, run recurring vendor and
contractor payments, and distribute rewards or aid in USDC, with the
owner approving only the large payments. The same pool also funds any
other connected agent, from research and operations to trading, DeFi,
or marketplace agents, each under its own cap. The buyer is anyone
running agents, a team, a trader, or a community, who needs one pool
with per-agent caps, an audit trail, and a human on large spend.

Built for **Stellar Hacks: Full Orbit** (DoraHacks). Uses two of the
required Stellar features: **Smart Accounts** and **Stablecoins** (Circle
USDC on testnet).

## Try it (about a minute)

1. Open the live demo and tap **Try / Get AgentCard**.
2. You get your own demo account — your own smart account on testnet,
   funded with 80 demo USDC, three agents with their own caps
   (Research 30, Shopping 10, Ops 50 USDC) and an approval threshold
   of 25 USDC. No wallet, no sign-up, nothing shared with other visitors.
3. Pay a small amount as an agent — it executes automatically. Pay above the
   threshold — it lands in your approval queue as a floating card;
   approve and it pays, reject and it never happens. Try to overspend a
   cap — the contract rejects it.
4. Every transaction links to stellar.expert. Caps and the approval
   threshold are customizable in Settings, written on-chain.
5. In Settings, create an API key for an agent and let your own external
   agent spend from the pool programmatically (see Agent API below).
   *(Live on the demo since 23 Dec 2026, verified end to end:
   key creation, automatic small payment, approval for a large one,
   idempotency, cap and auth rejection.)*

## How it works

```
┌─────────────┐   per-agent context rule    ┌──────────────────────┐
│  AI agent   │ ───────────────────────────▶│  Smart account       │
│  (signer)   │   cap + approval policy     │  (treasury, USDC)    │
└─────────────┘                             └──────────┬───────────┘
                                                       │ transfer
        ┌──────────────────┐    approve / reject       ▼
        │  Human owner     │ ───────────────▶  ┌──────────────────┐
        │  (dashboard)     │                   │   Destination    │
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
- **Agent API** (`dashboard/agent-api.mjs`) — a narrow door for the
  user's own external agent to *use* the pool. Management stays with the
  human in the dashboard; the API can never raise a cap, change the
  threshold, or approve its own payment. See below.
- **Honest boundaries**: this is a testnet demo. Visitors do not connect
  their own wallet yet, and payments go to a fixed demo merchant (below).
  Approvals have no expiry feature yet and cannot be revoked once
  granted — approving is a deliberate, final decision for that exact
  payment. In practice an approval is still bounded by the chain: the
  request's contract storage lives about 30 days (TTL, extended when
  touched), and each agent's context rule is provisioned valid for
  about 7 days, after which that rule can no longer pay at all.
  Approval expiry as a product feature is roadmap, not built. On the
  live contract, `request_payment` can be called by anyone — it moves
  no funds; the gate is owner approval plus exact-match consumption —
  and the dashboard server mitigates queue spam with rate limits and a
  bound on pending requests per pool. A hardened contract version in
  this repo (owner-authorized `request_payment`, exact-match index
  instead of a global queue scan) is unit-tested but **not deployed
  yet**; activating it needs a redeploy and a new contract ID. The
  server/UI audit fixes (session/job separation, logout revalidation,
  write rate limits, pending bounds, strict validation, idempotency
  TTL, security headers) were deployed to the live demo on 23 Dec
  2026 and verified end to end on a fresh demo account.

## Agent API

The human creates one API key per agent in Settings (shown once, stored
only as a hash, no automatic expiry in this demo, revocable by the user
at any time; logging out revokes every key). The
external agent then calls, with `Authorization: Bearer <key>`:

| Endpoint | What it does |
|---|---|
| `POST /v1/payments` | Request a payment: `{amount, idempotency_key}`. At/below the approval threshold and inside the cap it pays automatically; above the threshold it enters the on-chain approval queue; over the cap it is rejected. The idempotency key is required — a retry never pays twice. |
| `GET /v1/agent` | The agent's cap, used, remaining, and the approval threshold. |
| `GET /v1/payments/:id` | Status of its own approval request: `pending_approval` / `approved` / `paid` / `rejected`. Another agent's request is a 404. |

Per-key rate limiting applies (default 30/minute,
`API_RATE_LIMIT_PER_MINUTE`). Every API payment lands in the same
history as dashboard payments.

**Destination:** in real use a pool payment goes wherever the agent's
job requires — a merchant or paid service, or a protocol smart
contract: a DEX swap or perp position, a lending or yield-vault
deposit, staking, an NFT marketplace purchase or mint, an on-chain
game, oracle or paid data, storage or compute (DePIN), escrow, an
on-chain subscription, payroll streaming, or DAO operations. Those
are examples of pool use, not integrations that exist today, and they
would only ever be reachable through a recipient-address allowlist
managed by the human pool owner; the agent never freely chooses where
money goes. An allowlist alone is also not enough for all of them: a
simple payment is a USDC transfer, but opening a perp position or
depositing into a vault needs a contract method call with parameters,
not just money sent to an address. The roadmap is therefore two
stages — the human-managed allowlist first, then per-protocol
contract-call integrations. This testnet demo fixes the recipient to
a demo merchant for safety, and the API rejects any recipient field
rather than silently ignoring it. The allowlist, contract-call
integrations, registering your own agent identities beyond the three
example agents, approval expiry, and an MCP server (an agent-native
wrapper over this API) are roadmap, not built yet.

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

## Strongest proof, one click each

Proven on Stellar testnet with real Circle USDC. Each link opens the
transaction on stellar.expert:

- [Agent A pays 20 USDC from the shared pool, inside its 30 USDC cap](https://stellar.expert/explorer/testnet/tx/379fbc55789504ec8b7d306a9e1a06604153ad0b5d8a45d57f2d47a5420f08a3)
  — one pool, independent per-agent caps.
- [Agent B pays 8 USDC from the same pool, inside its own 10 USDC cap](https://stellar.expert/explorer/testnet/tx/3df91433ba67e9d790e7aa0eeaa6bf2c4c2e3dd4aa37af4609ba843076c04da2)
  — B's spending does not consume A's cap, and vice versa.
- [A small payment settles automatically below the 25 USDC threshold](https://stellar.expert/explorer/testnet/tx/313993ada73a731f8e714ac07a2d03ca5d35793d67305d7b7bd9db09294e60ab)
  — everyday payments need no human click.
- [A 30 USDC payment above the threshold enters the approval queue](https://stellar.expert/explorer/testnet/tx/77d867ace83e9da9079c835653e0a48786350f71cf1ea6457cd2bab8347eef52)
  — nothing moves while it waits.
- [The owner approves that exact payment](https://stellar.expert/explorer/testnet/tx/0f606e9a5d46ed5959a336d3b358ffbb03db9e0ef4d96d79fce8908acf7300f1),
  then [the agent pays 30 USDC and the approval is consumed](https://stellar.expert/explorer/testnet/tx/7f33c2966e135d6cd1d3cc99917de1045a14807d7f74cace660a0289ce71e5df)
  — one approval, one payment, no replay.
- [The owner rejects a 40 USDC request](https://stellar.expert/explorer/testnet/tx/0dc06d2e1ebbafe9b5bc5d872b476ab5eeb5157fd45eb1bf506d82ea2d431342)
  — a rejected payment can never execute.
- Over-cap payments are rejected by the contract during authorization
  simulation (`Error(Auth, InvalidAction)`), so they are never submitted
  and have no transaction hash; the stage-by-stage record, including the
  spending-limit data read back on-chain, is in
  [docs/TESTNET-PROOF.md](docs/TESTNET-PROOF.md).

## Run it yourself

```bash
cd dashboard
npm install
FEE_SECRET=S...testnet-secret... npm start   # http://localhost:8080
```

- Tests (no chain, no network): `npm test` — dashboard checks plus the
  agent API suite (key lifecycle, cap/approval routing, idempotency,
  rate limiting, regression wiring).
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
with 20 unit tests covering install, below-threshold rejection,
approve → exact-match consumption (once, including two identical
approvals), wrong amount/recipient, reject → never payable (and
identical re-request), owner `set_threshold`, per-rule thresholds,
owner-authorized `request_payment`, and insulation from other
accounts' request spam via the exact-match index.

```bash
cd contracts/approval-policy
cargo test
```

It builds against OpenZeppelin
[stellar-contracts](https://github.com/OpenZeppelin/stellar-contracts)
(`stellar-accounts`, pinned by rev in `Cargo.toml` with a committed
`Cargo.lock`); the spending-limit policy, verifier and smart account
are upstream examples from the same repo. Note: the contract source in
this repo is ahead of the live deployment above — owner-authorized
`request_payment` and the exact-match index are tested locally but not
yet redeployed, so the live contract ID still runs the earlier
unauthenticated, global-scan version (server-mitigated, see Honest
boundaries).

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
  on-chain approval queue, per-visitor demo dashboard, narrow agent
  API (fixed demo-merchant recipient).
- **Next:** redeploy the hardened approval contract already in this
  repo (owner-authorized requests, exact-match index), connect your
  own wallet (Freighter), register your own
  agent identities to the pool, a human-managed recipient-address
  allowlist (merchants, paid services, and protocol smart contracts —
  DEX/perp, lending and yield vaults, staking, NFT marketplace/mint,
  on-chain games, oracle/data, DePIN storage/compute, escrow,
  subscriptions, payroll streaming, DAO operations — included as
  examples; agents never freely choose destinations), then
  per-protocol contract-call integrations for destinations a plain
  transfer cannot reach, approval expiry, an MCP server over the
  agent API, approval notifications, audit receipts/CSV export.
- **Later — mainnet:** a separate, deliberate decision. Real funds mean
  audits, custody design, and payments regulation; that step happens
  only with evidence of real demand, not by default.

## License

Apache-2.0. Testnet demo — do not use these keys or this session store
with mainnet funds.
