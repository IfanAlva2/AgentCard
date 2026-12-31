# Hardened approval contract — testnet proof and live status

The hardened approval policy (`contracts/approval-policy`, owner
`require_auth()` on `request_payment`/`approve`/`reject`/`set_threshold`,
exact-match approved index) was deployed as a **new Stellar testnet
contract**, proven end-to-end from a local dashboard copy, and then
activated on the live demo on 31 Dec 2026. New demo sessions on the main
demo (https://dzn1jqzaqphml.cloudfront.net) and the Railway fallback
install the hardened policy; sessions provisioned earlier keep the
legacy approval contract their wallet was created with, per session.

## Deployment (31 Dec 2026, testnet)

- Contract: `CCV36HADKDJYG7W4DR3SL5WFNKQCESEN4352VLU7HHD5EBCHXTOPFJQZ`
- Wasm hash: `26f3b828972c29e18f4b96c86c8677eacddf74b81b1b5d289e419610bc01dab9`
- Upload tx: `d7023ee435ca38938874b4a3113b3773d35de599360a977e652de5148f6011e5`
- Deploy tx: `00964f5600a3d3b9fd286cc5ce9a81b199a869ab709eaaf822d2c6e827461d11`
- Contract unit tests: 20 passed (`cargo test`), including
  `request_payment_requires_owner_auth` without auth mocks.

## End-to-end proof (local copy, before activation)

Local dashboard started with `APPROVAL_POLICY` pointed at the new
contract and a fresh testnet fee account; `request_payment` is now
signed by the pool owner instead of the fee account (the older live
contract accepts an owner-signed call too).

- Provisioned smart account:
  `CBKKPFY2BH3KHY7K3C7YUSRZMXTW2FUU3KJRD3S5KBZ4XYAVPHDL44KH`, treasury 80 USDC
- Simulation of 30 USDC (Ops): route `approval`, no transaction created
- Owner-signed `request_payment` (30 USDC): request #2,
  tx `86c48ead254bec219a4d3cb7a8d6ec17063f4d7d10414cfcc5e7285f87624466`
- Non-owner `request_payment` submitted to the network: **FAILED**,
  tx `1c9aabace27f27f4d2d5d3db0c01b19aabe28ffe29648fccaa60b1ff16213180`
  (simulation alone does not verify `require_auth`, so this was a real
  submission the network rejected)
- Non-owner `approve` submitted to the network: **FAILED**,
  tx `9ebbdfa96bd762ec6e693196c41e40a79197fdeb31c92afd9d52129f428ac78e`
- Owner approve via dashboard:
  tx `48d16e57f7a212b03e816b8629f3d9ceba1bf919adfa9daedd7667fcef5ef60c`
- Payment executed:
  tx `1cab04fd4819dc6a700103d17f84737419cd28f49ca141c1f45a9625d16e173f`,
  treasury 80 → 50 USDC, queue empty

## Activation on the live demo (done, 31 Dec 2026)

`APPROVAL_POLICY=CCV36HADKDJYG7W4DR3SL5WFNKQCESEN4352VLU7HHD5EBCHXTOPFJQZ`
is set on both demo services. New visitor accounts install the hardened
policy; existing visitor accounts keep the policy they were provisioned
with. The full demo flow was re-verified after activation on both
services: provisioning with treasury 80 USDC, a 5 USDC payment settling
automatically (80 → 75), a 30 USDC request waiting in the approval
queue and paying after owner approval (75 → 45), and an over-cap payment
rejected by the contract with no funds moved. Approval requests also
expire after 24 hours in the dashboard/API layer; expiry was verified
with aged test requests and the live `expiresAt` shown on real queue
entries, not by waiting a real 24 hours.

## Owner key-control proof (no KYC)

Settings → Owner key control: the human signs a single-use, 5-minute
challenge with a Stellar keypair they hold outside the server and pastes
back only the public key + signature. This proves control of that key at
that moment. It does **not** prove legal/human identity — anyone holding
the key passes, and no KYC or personal data is involved.
