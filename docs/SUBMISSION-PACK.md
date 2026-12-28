# AgentCard — submission pack

Stellar Hacks: Full Orbit (DoraHacks). Deadline **30 Dec 2026 03:00 WIB**.
Form mapped read-only 19 Dec 2026: required fields are Build name, Brief
Description, Full Description (rich text; screenshots via Insert Image),
and Contact Email + Telegram. GitHub repo link is required in practice;
Website link carries the live demo. Demo video is **optional** per the
official page and takes a YouTube link, not an upload. No presentation
upload, no screenshot/track/contract-ID fields — contract IDs and tx
hashes go in the Full Description and README. Logo and tags optional.
Flow: Create Build, then Submit for Review with the Terms checkbox.
**There is no Save draft** — fill it in one sitting.

**Status: submitted 28 Dec 2026, Under Review.** Build:
https://dorahacks.io/build/57086 (submitted as @musuhshiba to Stellar
Hacks: Full Orbit; both screenshots are in the Full Description; the
form's 256-character limit meant a shortened Brief Description was
used; tag is AI only, as Blockchain/Rust were not in the form preset;
backup contact is Discord alzion_7, as the form has no email field). The demo video (v6, with live dashboard recording) is published:
https://youtu.be/H_PqTHYwx9c. The narrow
external-agent API described below is live on the demo and was verified
end to end on 23 Dec 2026 (provision, create key in Settings, external
API pay 5 USDC automatically, idempotency retry did not double-pay,
30 USDC waited in approval and paid after dashboard approval, over-cap
payment rejected, wrong key rejected, pre-existing demo flow intact).
The audit-fix package (session/job separation, logout revalidation,
write rate limits and pending bounds, strict validation, idempotency
TTL, security headers, UI fixes) was deployed to the same Railway
service on 23 Dec 2026 ~18:48 WIB (deployment SUCCESS) and verified
live on a fresh demo account the same evening: provisioning, caps
30/10/50 and threshold 25, API key creation, automatic 5 USDC API
payment, idempotency retry without double-pay, 30 USDC approval then
paid, over-cap rejection recorded as blocked, wrong key rejected,
`approve:"false"` rejected as invalid, demo approve/reject flow
intact, logout revoking the API key and session, and `/healthz`
returning only `{"ok":true}`. The hardened approval contract in the
repo is still **not** live; the live contract is the earlier version,
server-mitigated as described below. This pack was swept against the
final state before the form was filled.

## Field map (paste in this order)

1. **Build name:** AgentCard — a corporate card for AI agents, on Stellar
2. **Brief Description:** the Short description below.
3. **Build Logo:** optional — Letter or Default is fine.
4. **Tags:** AI, Blockchain, Rust (from the form's preset list).
5. **Team Info:** leave as-is (solo).
6. **Links:** + GitHub Repo → https://github.com/IfanAlva2/AgentCard ·
   + Website → https://agentcard-production-cfc12507.up.railway.app ·
   + Video → https://youtu.be/H_PqTHYwx9c (published 25 Dec 2026)
7. **Contact Info:** fill email + Telegram from team records at submit
   time (not stored in this repo).
8. **Full Description:** the Long description below, with
   `screenshot-dashboard.png` and `screenshot-approval.png` inserted
   via Insert Image after the live-demo paragraph.
9. **Create**, then in the submission modal select the Build, tick
   Terms, **Submit for Review** — only on the project owner's explicit
   go-ahead.

## Copy-paste draft (English)

- **Title:** AgentCard — a corporate card for AI agents, on Stellar

- **Tagline:** One shared USDC pool for the agents you connect:
  each agent spends within its own cap, small payments are automatic,
  and large payments need human approval.

- **Short description:** AgentCard is a money pool for AI agents on
  Stellar, not an agent itself. One Soroban smart account holds the
  shared USDC treasury; each connected agent draws from that pool
  under its own spending cap, payments above a threshold wait in an
  on-chain approval queue, and overspending is rejected by contract.
  Your own external agent can spend from the pool through a per-agent
  API key, inside the same cap and approval rules. Live testnet demo:
  anyone can try it in about a minute, no wallet or sign-up.

- **Long description:**

  AI agents already research, shop, trade, and operate — and sooner or
  later they need money to do their work. Handing an agent a raw
  wallet key means it can spend everything: no budget, no approval,
  no audit trail. AgentCard takes the other side of that problem. It
  is not an agent, and it does not build trading or shopping agents
  for you. It is the shared money pool those agents draw from, plus
  the rules that govern every draw.

  Whatever the agent's skill — trading or perpetuals, DeFi yield or
  staking, NFT purchases, on-chain games, shopping, paid research,
  data and compute, operations, or recurring payments — the money
  question is the same: how much may this agent
  spend on its own, and when must a human say yes first? AgentCard
  answers that question once, on-chain, for every agent connected to
  the pool. A distribution agent would be the same shape in the
  other direction: small airdrop or reward payments could flow
  automatically inside its cap, while a large transfer stops for
  human approval, with every payment recorded. That would be a use
  of the pool, not a
  separate payout product — payout rails are already well served.
  AgentCard's edge is the agent working inside a cap, automatic
  below the threshold, human-approved above it, and auditable
  throughout. Approvals in this build have no expiry feature and
  cannot be revoked once granted (see honest limits below).

  One Soroban smart account holds the shared USDC treasury. Each
  connected agent is a
  signer with its own context rule carrying two policies: a spending
  cap (OpenZeppelin stellar-accounts spending-limit policy) and a
  custom approval policy written for this project. Payments at or
  below the approval threshold (25 USDC by default) execute
  automatically — but they still count against, and are still bound by,
  the agent's spending cap. Above the threshold, the contract holds
  the payment until a human approves — and the approval is
  exact-match: same account, same agent rule, same recipient, same
  amount, consumed once, so it cannot be replayed or redirected to
  a different payment. If the human rejects, that request is dead;
  the agent may submit an identical payment again as a brand-new
  request, which needs a fresh approval. An agent that tries to
  spend past its cap is rejected by the contract outright. The
  limits are enforced on-chain, not by trusting the dashboard.

  The live demo provisions every visitor their own testnet pool with
  80 demo USDC and three example agents connected to it — Research
  (cap 30), Shopping (cap 10), Ops (cap 50). They are examples of
  agents drawing from one pool, not the boundary of the product:
  the pool rules do not care what skill an agent has. Judges can try
  the real flow end to end: pay small, request large, approve,
  overspend and watch the contract say no. Caps and the approval
  threshold are customizable and written on-chain. Every executed
  payment is a real Circle USDC testnet transaction, clickable
  through to stellar.expert; blocked attempts are recorded in the
  history without a transaction, since no funds move.

  An external agent the user already runs can use the pool directly:
  the human creates one API key per agent in the dashboard (shown once,
  stored hashed, no automatic expiry in this demo, revocable by the
  user at any time; logging out revokes every key), and the
  agent can request a payment, check its remaining cap, and check an
  approval's status — nothing more. It cannot raise its own cap, move
  the threshold, or approve its own payment; management stays human.
  Payments carry a required idempotency key, so a retry never pays
  twice, and every API payment lands in the same auditable history.
  In real use the destination is whatever the agent's job requires —
  a merchant or paid service, or a protocol smart contract: a DEX
  swap or perp position, a lending or yield-vault deposit, staking,
  an NFT marketplace purchase or mint, an on-chain game, oracle or
  paid data, storage or compute (DePIN), escrow, an on-chain
  subscription, payroll streaming, or DAO operations. Those are
  examples of pool use, not integrations that exist today, and they
  would only ever be reachable through a recipient-address allowlist
  managed by the human pool owner; the agent never freely chooses
  where money goes. An allowlist alone is also not enough for all of
  them: a simple payment is a USDC transfer, but opening a perp
  position or depositing into a vault needs a contract method call
  with parameters, not just money sent to an address. So the roadmap
  is two stages — the human-managed allowlist first, then
  per-protocol contract-call integrations. This testnet demo
  deliberately fixes the recipient to a demo merchant and rejects any
  recipient field; the allowlist and contract integrations are
  roadmap, stated as such and not built yet.

  Caps are permission limits, not balances — 80 demo USDC is just a
  starting treasury; a real team funds it with any amount.

  Honest limits of this hackathon build: demo accounts are
  custodial — the owner and agent keys for a visitor's demo account
  are held server-side, encrypted, until the visitor logs out, at
  which point the keys are deleted. That is a demo convenience, not
  the intended custody model; connecting your own wallet is on the
  roadmap below. Approvals also have no expiry feature yet and cannot
  be revoked once granted, so approving is a deliberate, final
  decision for that exact payment. In practice an approval is still
  bounded by the chain: the request's contract storage lives about
  30 days (TTL, extended when touched), and each agent's context rule
  is provisioned valid for about 7 days, after which that rule can no
  longer pay at all. Approval expiry as a product feature is a stated
  limitation and roadmap item, not a feature of this build. On the
  live approval contract, creating a queue request is unauthenticated
  (it moves no funds; only the owner can approve, and only an approved
  exact match can execute), and the dashboard server mitigates queue
  spam with rate limits and a bound on pending requests per pool. A
  hardened contract version — owner-authorized requests and an
  exact-match index instead of a global queue scan — is unit-tested in
  the repo but not yet redeployed; the live contract ID below is the
  earlier version.

  Live on Stellar testnet — verify it yourself: approval policy
  CCNLC7Y6LJKECTOASCJBDWGZWTPANNUWYWG7QJV64HF7R7I3CDL3QJ2H,
  spending-limit policy
  CASYN52FT3YURHLLMGPU53TL2EE3N7GPH47334X6U5YCY6XULSRJBUI3, ed25519
  verifier CCRDGPXEMUYMJF23MLDO3L64MPRD3BOMPQSYCQONTZCGZ2HVVLVMR76D,
  Circle USDC SAC
  CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA. Full
  stage-by-stage proof with transaction hashes is in the repo at
  docs/TESTNET-PROOF.md.

  Roadmap: now, a testnet hackathon build with per-visitor demo
  pools, example agents, and the narrow agent API above. Next, the
  doors that widen the pool model: redeploy the hardened approval
  contract, register your own agent identities
  to your pool, a human-managed recipient-address allowlist (merchants,
  paid services, and protocol smart contracts — DEX/perp, lending and
  yield vaults, staking, NFT marketplace/mint, on-chain games,
  oracle/data, DePIN storage/compute, escrow, subscriptions, payroll
  streaming, DAO operations — included as examples; agents never
  freely choose destinations), then per-protocol contract-call
  integrations for the destinations a plain transfer cannot reach,
  approval
  expiry, and an MCP server so agent-native tools can
  call the pool directly — alongside connecting your own wallet
  (Freighter), approval notifications, and audit CSV export. Scheduled mass distribution
  for airdrop and reward agents belongs on that same roadmap; it is
  not built yet, and neither is mainnet. Mainnet stays a separate,
  deliberate decision — real funds mean audits, custody design, and
  payments regulation, only with evidence of demand. The buyer is
  anyone running agents — a team, a trader, a community — who needs
  one pool with per-agent caps, an audit trail, and a human on large
  spend; pricing would be a per-transaction fee and/or team
  subscription.

- **Stellar features used:** Smart Accounts (context rules + policies
  on a Soroban smart account), Stablecoins (Circle USDC on testnet).

- **Tech stack:** Soroban/Rust custom approval-policy contract
  (unit-tested, 20 tests; dependency pinned by rev with a committed
  Cargo.lock), OpenZeppelin stellar-accounts
  spending-limit policy + verifier, Node dashboard on Railway
  (per-visitor demo provisioning, encrypted persistent sessions,
  monitored USDC pool with auto-refill), narrow external-agent API
  (per-agent hashed keys, idempotency, per-key rate limits;
  unit-tested), stellar.expert audit links.

- **Links:**
  - Live demo: https://agentcard-production-cfc12507.up.railway.app
  - Repo: https://github.com/IfanAlva2/AgentCard
  - Video: https://youtu.be/H_PqTHYwx9c

## Assets

- **Video:** published 25 Dec 2026 at https://youtu.be/H_PqTHYwx9c
  (1:55, captions, live dashboard recording segment; on-screen numbers
  match the current defaults: treasury 80, caps 30 / 10 / 50,
  threshold 25). The video file itself is not stored in this repo
  (large media is gitignored).
- **Presentation:** `agentcard-presentation.pdf` — 6 slides, agent
  caps read 30 / 10 / 50.
- **Screenshots:** `screenshot-dashboard.png` (1600×1400, example
  account with caps 30 / 10 / 50 and approval threshold 25) and
  `screenshot-approval.png` (1600×1400, 30 USDC request against the
  25 threshold), inserted into the Full Description via Insert Image
  (no separate field).

## Checklist to submit

- [x] Public GitHub repo live: https://github.com/IfanAlva2/AgentCard
      (secret-scan clean, README judge-runnable).
- [x] DoraHacks joined, profile 100% complete.
- [x] Presentation built (6 slides, caps 30 / 10 / 50).
- [x] Screenshots current (caps 30 / 10 / 50, threshold 25).
- [x] DoraHacks form fields mapped read-only (19 Dec 2026); field
      map above. Build created and submitted 28 Dec 2026:
      https://dorahacks.io/build/57086, status Under Review.
- [x] Narrow agent API built and verified live end to end
      23 Dec 2026 (fixed demo-merchant recipient for the testnet demo,
      API keys with no automatic expiry but revocable any time; MCP,
      human-managed recipient allowlist, and approval expiry roadmap,
      not built).
- [x] Approval-contract hardening written and unit-tested locally
      (owner-authorized `request_payment`, exact-match index, 20/20
      contract tests; dependency pinned, Cargo.lock committed).
      **Not deployed** — the live contract ID above is still the
      earlier version, server-mitigated against queue spam.
- [x] Audit-fix package deployed to Railway and verified live on a
      fresh demo account 23 Dec 2026 ~18:48–18:54 WIB (deployment
      SUCCESS; API, approval, blocked, idempotency, logout-revocation
      and healthz checks passed). The hardened contract was **not**
      activated in this deploy.
- [x] Push to GitHub so the public repo matches the live demo
      (done 25 Dec 2026 after audit, on the project owner's word).
      Activating the hardened contract redeploy remains a separate
      decision (new contract ID would need updating here and in the
      README).
- [x] Video published 25 Dec 2026: https://youtu.be/H_PqTHYwx9c
      (v6 with live dashboard recording, numbers 80 / 30 / 10 / 50 / 25).
- [x] Final sweep of this pack against the live state (27 Dec 2026
      morning: dashboard, repo and video links all returned 200;
      screenshots and presentation present; caps 30 / 10 / 50
      consistent).
- [x] Submitted 28 Dec 2026 on the project owner's explicit go-ahead,
      ahead of the 30 Dec 2026 03:00 WIB deadline. Build:
      https://dorahacks.io/build/57086, status Under Review, both
      screenshots in the Full Description.
