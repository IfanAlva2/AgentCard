# AgentCard — submission pack

Stellar Hacks: Full Orbit (DoraHacks). **Status: submitted 28 Dec 2026,
Under Review.** Build: https://dorahacks.io/build/57086 (submitted as
@musuhshiba). The deadline was extended by the organizers to
**2 Jan 2027 00:00 WIB**; the build page remains editable and was last
aligned with the live demo on 31 Dec 2026. No withdraw/resubmit.

## Current links

- Live demo (Stellar testnet): https://dzn1jqzaqphml.cloudfront.net
- Fallback demo: https://agentcard-production-cfc12507.up.railway.app
- Repo: https://github.com/IfanAlva2/AgentCard
- Video: https://youtu.be/3iSBE8kUi2U

## What the build page says (aligned 31 Dec 2026)

- **Brief:** One shared USDC pool for a team of AI agents on Stellar.
  Each agent spends within its own contract-enforced cap, small payments
  settle automatically, and large payments wait for human approval.
- **Full description:** shared USDC budget for a team of AI agents; one
  Soroban smart account holds the pool; per-agent contract-enforced
  caps; payments above the owner's threshold wait in an on-chain
  approval queue for exact-match human approval. Live demo: 80 demo
  USDC, Research cap 30, Shopping cap 10, Ops cap 50, threshold 25,
  real Circle USDC testnet transactions linked to stellar.expert.
  Owner controls live in the dashboard: human-managed recipient
  allowlist with per-recipient limits, recurring payment schedules,
  per-agent history with CSV/JSON export, payment simulation,
  dashboard notifications, and approval requests expiring after
  24 hours. External agents use a per-agent API key with four
  endpoints (request a payment, simulate, check remaining cap, check
  approval status); an MCP wrapper exposes the same use-only
  capabilities as three tools. Agents cannot raise caps, change the
  threshold, manage the allowlist or schedules, or approve their own
  payments; management stays human. Both screenshots sit after the
  live-demo paragraph. Tag: AI. Logo: letter A.

## Honest limits (as stated publicly)

- Testnet demo with custodial demo keys held server-side, encrypted at
  rest; visitors do not connect their own wallet for pool actions.
- Recipient allowlist and per-recipient limits are enforced server-side
  in this demo, not on-chain.
- New demo sessions install the hardened approval contract
  (`CCV36HADKDJYG7W4DR3SL5WFNKQCESEN4352VLU7HHD5EBCHXTOPFJQZ`,
  owner-authorized requests, exact-match approval consumed once);
  earlier sessions keep the legacy contract
  (`CCNLC7Y6LJKECTOASCJBDWGZWTPANNUWYWG7QJV64HF7R7I3CDL3QJ2H`) they were
  provisioned with. Proof: `docs/HARDENED-TESTNET-PROOF.md`.
- Approval requests expire after 24 hours and then can no longer be
  approved. Expiry was verified with aged test requests and the live
  `expiresAt` on real queue entries; a real 24-hour wait was not run.
- The owner key-control challenge proves control of a Stellar key the
  human holds; it does not prove human or legal identity. The session
  cookie remains the demo's bearer credential. See `docs/OWNER-AUTH.md`.
- The post-approval modal wording fix is live on the main demo; the
  Railway fallback still shows the older modal sentence (cosmetic only,
  demo function unchanged).

## Verification record (31 Dec 2026)

- Full flow on the main demo after the latest deploy: provisioning
  treasury 80 USDC, Research pays 5 automatically (80 → 75), Ops
  requests 30, waits in the approval queue, pays after approval
  (75 → 45), Shopping overspend above its cap rejected by the contract
  with no funds moved.
- Recurring schedules proven live on testnet: a scheduled 1 USDC
  payment executed by the schedule engine itself, treasury 80 → 79,
  test schedule deleted afterwards.
- Local suites before deploy: dashboard 160 checks passed, agent API
  93 checks passed, contract 20 unit tests passed.
- README, this pack, and the build page were swept against each other
  and the live demo on 31 Dec 2026.

## Assets in this repo

- `screenshot-dashboard.png` and `screenshot-approval.png` — captured
  from the live demo on 31 Dec 2026 (dashboard with caps
  30 / 10 / 50 and threshold 25; approval queue with a 30 USDC request
  against the 25 threshold).
- `agentcard-presentation.pdf` — presentation aligned with the current
  demo and claims on 31 Dec 2026.
- Stage-by-stage testnet proof with transaction hashes:
  `docs/TESTNET-PROOF.md`.
