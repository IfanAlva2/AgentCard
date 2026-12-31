# AgentCard — a corporate card for AI agents, on Stellar

**Live demo (Stellar testnet): https://dzn1jqzaqphml.cloudfront.net**

Fallback demo: https://agentcard-production-cfc12507.up.railway.app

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
6. Also in Settings: manage the recipient allowlist and per-recipient
   limits, schedule recurring payments, and prove control of a Stellar
   key you hold. History filters per agent and exports CSV/JSON.
   Approval requests expire after 24 hours, and the dashboard notifies
   you when one arrives or expires.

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
- **Owner controls** — the human manages the recipient allowlist,
  per-recipient limits, recurring payment schedules, caps, threshold,
  and API keys in the dashboard. Agents cannot change any of them.
  Before paying, the dashboard and API can simulate a payment: route
  (automatic, approval, or rejected), remaining cap, and whether the
  recipient is allowed, without creating a transaction.
- **MCP wrapper** (`dashboard/mcp.mjs`) — a thin stdio wrapper over the
  same per-agent API with exactly three tools: request a payment,
  check remaining cap, and check approval status. No management tools.
- **Honest boundaries**: this is a testnet demo with custodial demo
  keys held server-side, encrypted at rest; visitors do not connect
  their own wallet for pool actions. The recipient allowlist and
  per-recipient limits are enforced server-side in this demo, not
  on-chain. Approval requests expire after 24 hours and then can no
  longer be approved; an approval already granted is exact-match and
  consumed once. New demo sessions install the hardened approval
  contract (owner-authorized `request_payment`, exact-match index);
  sessions provisioned earlier keep the legacy contract their wallet
  was created with. An owner key-control challenge in Settings proves
  control of a Stellar key the human holds; it does not prove human
  or legal identity, and the session cookie remains the demo's bearer
  credential.

## Agent API

The human creates one API key per agent in Settings (shown once, stored
only as a hash, no automatic expiry in this demo, revocable by the user
at any time; logging out revokes every key). The
external agent then calls, with `Authorization: Bearer <key>`:

| Endpoint | What it does |
|---|---|
| `POST /v1/payments` | Request a payment: `{amount, idempotency_key, recipient?}`. The recipient defaults to the demo merchant and must be on the human-managed allowlist. At/below the approval threshold and inside the cap it pays automatically; above the threshold it enters the on-chain approval queue; over the cap or a per-recipient limit it is rejected. The idempotency key is required — a retry never pays twice. |
| `POST /v1/simulate` | Read-only preview: route, remaining cap, threshold, and recipient eligibility, with no transaction and no state change. |
| `GET /v1/agent` | The agent's cap, used, remaining, and the approval threshold. |
| `GET /v1/payments/:id` | Status of its own approval request: `pending_approval` / `approved` / `paid` / `rejected`. Another agent's request is a 404. |

Per-key rate limiting applies (default 30/minute,
`API_RATE_LIMIT_PER_MINUTE`). Every API payment lands in the same
history as dashboard payments.

**Destination:** payments go to the demo merchant by default, or to a
recipient address the human pool owner added to the allowlist in
Settings, within any per-recipient limit the owner set. The agent
never freely chooses where money goes, and allowlist enforcement in
this demo is server-side, not on-chain. Recurring schedules are
created, paused, and deleted by the human only and run through the
same cap, allowlist, per-recipient limit, and approval rules.

## Live testnet deployment

| Piece | Address |
|---|---|
| Approval policy (hardened, new sessions) | `CCV36HADKDJYG7W4DR3SL5WFNKQCESEN4352VLU7HHD5EBCHXTOPFJQZ` |
| Approval policy (legacy, earlier sessions) | `CCNLC7Y6LJKECTOASCJBDWGZWTPANNUWYWG7QJV64HF7R7I3CDL3QJ2H` |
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
are upstream examples from the same repo. The hardened contract is
deployed on testnet and active for new demo sessions; earlier sessions
keep the legacy contract they were provisioned with.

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

## License

Apache-2.0. Testnet demo — do not use these keys or this session store
with mainnet funds.
