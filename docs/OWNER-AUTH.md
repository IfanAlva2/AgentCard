# Owner auth — honest scope (local copy, testnet demo)

What exists today:

- Each visitor session has a server-held testnet owner keypair plus three
  agent keypairs, persisted encrypted at rest. The dashboard session
  cookie is the bearer credential; there is no email/password login and
  no human-identity proof.
- Owner-managed actions (approve/reject, cap, threshold, settings incl.
  recipient allowlist, API-key create/revoke) now pass
  `assertOwnerSession`: the session must be live and the server must
  still hold a working owner keypair, proven locally by signing and
  verifying a fresh random challenge. This proves key possession
  server-side only.
- Agent/API keys cannot approve, raise caps, change threshold, manage
  keys, or change the allowlist.

What is NOT proven / NOT live:

- Human identity is not proven. Anyone holding the session cookie is
  treated as the owner in this testnet demo.
- The hardened approval contract in `contracts/approval-policy`
  (`owner.require_auth()` on `request_payment`/`approve`/`reject`,
  exact-match index) was deployed 31 Dec 2026 as a separate testnet
  contract (`CCV36HADKDJYG7W4DR3SL5WFNKQCESEN4352VLU7HHD5EBCHXTOPFJQZ`)
  and proven end-to-end from the local copy, including real non-owner
  submissions the network rejected. See `docs/HARDENED-TESTNET-PROOF.md`.
  The main demo still uses the previous contract; activating the
  hardened one there is an env change plus restart and still needs the
  owner's explicit word. `request_payment` is now signed by the pool
  owner instead of the fee account.
- Recipient allowlist enforcement is server-side in this demo, not
  on-chain.

Owner key-control challenge (Settings): the human can prove control of
a Stellar key they hold by signing a single-use challenge — no KYC, no
personal data, secret never pasted. Key control only, not identity.

Before real funds: owner key held by the human for every owner action
(wallet/passkey signing), hardened contract activated on the live demo,
and allowlist enforced on-chain or by the owner's own signing policy.
