# AgentCard — submission pack (draft, prepared 16 Dec 2026)

Stellar Hacks: Full Orbit (DoraHacks). Deadline **30 Dec 2026 03:00 WIB**.
Required: public repo, demo video 2–5 min showing chain interaction,
presentation, 2 screenshots. No separate whitepaper; README carries the
short roadmap.

## Demo video script (~3 min, English narration)

Record at desktop width, one take if possible. Provisioning takes
35–55 s: either speed that segment up 4x and label it on screen
("provisioning, sped up"), or pre-create the demo account and say so.
Never fake a payment — every payment shown is a real testnet tx.

| Time | On screen | Narration |
|---|---|---|
| 0:00–0:20 | Landing page, hero + 3D card | "AI agents need to pay for data, APIs and compute. Giving an agent a raw wallet key means it can spend everything. AgentCard gives each agent a corporate card instead — on Stellar." |
| 0:20–0:45 | Tap Try / Get AgentCard, account provisions (sped up, labelled) | "No wallet, no sign-up. You get your own smart account on Stellar testnet, funded with 80 demo USDC, and three agents, each with its own spending cap." |
| 0:45–1:10 | Dashboard: agent cards, caps, usage bars | "Research can spend 30, Shopping 10, Ops 100. The caps are not server rules — a Soroban policy on the smart account enforces them, so an agent cannot bypass them." |
| 1:10–1:35 | Small payment (e.g. 5 USDC) executes instantly | "Small payments just work. Five USDC, paid instantly, real Circle USDC on testnet." |
| 1:35–2:15 | Large payment (above 25 threshold) → floating approval card → Approve → pays | "Above the 25 USDC threshold, the contract stops the payment and asks a human. I approve — and only this exact payment, this amount, this recipient, can now go through. One approval, one payment." |
| 2:15–2:35 | Overspend attempt → contract rejects | "And if an agent tries to overspend its cap, the contract rejects it outright. Nobody has to trust the dashboard." |
| 2:35–2:55 | History, click a tx → stellar.expert | "Every payment is on-chain and auditable — here it is on the explorer." |
| 2:55–3:10 | Settings: change cap / threshold | "Caps and the approval threshold are customizable, written on-chain. Next: connect your own wallet and an agent API, so agents pay programmatically. AgentCard — your agents can spend, you stay in control." |

Fallbacks while recording: if provisioning is slow, keep the sped-up
segment; if the pool is refilling, wait — `/healthz` shows pool state.
Do a full dry run first with a throwaway account.

## Presentation (6 slides)

1. **Problem** — agents need to pay; a raw key can spend everything;
   teams need budgets, audit, and a human for large spend.
2. **Solution** — AgentCard: per-agent cards on one treasury; small
   payments automatic, large payments need human approval.
3. **How it works** — smart account + two policies (spending limit,
   custom approval policy with exact-match consumption); diagram from
   README.
4. **Proof** — live demo URL, testnet tx hashes, 14 contract unit
   tests, per-visitor demo accounts, monitored USDC pool.
5. **Why Stellar / market** — cheap fast stablecoin payments,
   policy-based smart accounts; buyer = teams running many agents;
   model = per-transaction fee and/or team subscription (roadmap).
6. **Roadmap** — now testnet hackathon; next Freighter connect, agent
   API, notifications, audit CSV; mainnet later as a separate,
   deliberate decision.

## Screenshots (2 required)

1. Dashboard with the three agent cards, caps and usage visible.
2. Approval floating card over the dashboard (or History with an
   explorer-linked payment if the modal shot is unclear).
Desktop width, dark UI as-is, no personal data in frame.

## DoraHacks form draft (English, adjust to actual fields)

- **Title:** AgentCard — a corporate card for AI agents, on Stellar
- **Tagline:** Per-agent budgets enforced by a Soroban smart account:
  small payments automatic, large payments need human approval.
- **Short description:** AgentCard gives each AI agent a card instead
  of a raw wallet key. One USDC treasury, a spending cap per agent,
  and an on-chain approval queue above a threshold — enforced by
  contract, not by a server. Live testnet demo: anyone can try it in
  30 seconds, no wallet or sign-up.
- **Stellar features used:** Smart Accounts, Stablecoins (Circle USDC
  on testnet).
- **Tech:** Soroban/Rust approval-policy contract (custom, unit-tested),
  OpenZeppelin stellar-accounts spending-limit policy + verifier,
  Node dashboard on Railway, stellar.expert for audit links.
- **Links:** live demo
  https://agentcard-production-cfc12507.up.railway.app · repo (once
  created) · video (once recorded).

## Checklist to submit

- [ ] Create empty public GitHub repo `IfanAlva2/agentcard`, select it
      in the Muse GitHub App, push this prepared repo.
- [ ] Confirm DoraHacks account has joined Stellar Hacks: Full Orbit;
      map the exact submission form fields.
- [ ] Record video from the script above; upload; add link to form.
- [ ] Build presentation from the 6-slide outline; take 2 screenshots.
- [ ] Final check: live demo Try flow works, pool healthy, README
      links correct. Submit before 30 Dec 2026 03:00 WIB — aim a day
      early.
