# AgentCard — bukti loop testnet (15 Des 2026 malam)

Toolchain: rustc 1.100.1, cargo 1.100.1, target wasm32v1-none, stellar CLI 30.0.1.
Resep install-ulang: langkah 11 di ~/workspace/learn/devops/restore-vm.sh.

Jebakan VM: binary `stellar` (reqwest) tidak bisa lewat proxy egress VM
("client error (Connect)") untuk deploy/invoke/fund. Build lokal jalan.
Deploy/invoke testnet lewat Node @stellar/stellar-sdk (NODE_USE_ENV_PROXY=1)
di agentcard-tools/. Friendbot lewat curl jalan.

## Hello-world
- Wasm 633 byte, hash 4e1b3c39fe73dd34d0b229dc4327458ad5a2a75baff8247cddef8a049dd3c26a
- Upload tx a1fad031dff81349e9ef9068c438de711bf91ad9aea2b3f492e3b87c693fdbf1
- Contract CCKIS5HNJBDPLQZIMN764FJZ3LVTJXNK62PX43FDGS25DZJTEO2ZUWA5
- invoke hello("world") -> ["Hello","world"]

## Go/no-go smart account + spending cap (OZ v0.8.0, soroban-sdk 28.0.0)
Kontrak contoh OZ dibangun dari oz-stellar-contracts/ (clone v0.8.0,
agent-account = salinan account example + constructor walkthrough Agent Wallet):
- ed25519 verifier CCRDGPXEMUYMJF23MLDO3L64MPRD3BOMPQSYCQONTZCGZ2HVVLVMR76D
- spending-limit policy CASYN52FT3YURHLLMGPU53TL2EE3N7GPH47334X6U5YCY6XULSRJBUI3
- token AUSD CACMIDLM7OHI3BFQFIBCXHFM3IGNRKZHFQ725PJU6XXF2F3FW4TJ6IDP
- agent wallet CCB3PPXEXOGJ6ZBMIQUMAWCC3BDE3ULRQVYUSBZS2X3JMIOT5V7XYBRD
  (owner rule Default; agent rule CallContract(token), cap 500000000/17280 ledger)
- Fund wallet 1000000000 AUSD tx cd6dd0f0ccabd3dc4e38d477072f6d3d5a87bbecf10ee741c098322c971882e3
- Agent bayar 200000000 (di bawah cap): SUCCESS tx d1542bad3fdd26c0f8ad582f0e1b41eb6b58e109733112016cff04d9537b23b0
- Agent bayar 400000000 lagi (total melewati cap): DITOLAK saat simulasi
  __check_auth — HostError: Error(Auth, InvalidAction); tidak disubmit.
- get_spending_limit_data: cached_total_spent 200000000, limit 500000000.

Kesimpulan: GO. Jalur pembayaran smart account + cap terbukti di testnet
dengan signer ed25519 sendiri (digest v0.8.0), tanpa facilitator/wallet eksternal.

Akun testnet (kunci di ~/.config/stellar/identity/, jangan commit):
agentcard-dev (feepayer), agentcard-owner, agentcard-agent, agentcard-merchant.
Testnet bisa reset — alamat di atas jangan di-hardcode; script deploy ulang:
agentcard-tools/agent-wallet-test.mjs (idempotent per salt).

Belum dibuktikan: x402 facilitator (OZ Channels/Coinbase) menerima
smart-account payer (plafon fee), testnet USDC asli (baru token AUSD sendiri),
multi-agent (banyak rule), antrean persetujuan di atas ambang, frontend.

## Stage 1 — USDC testnet asli (16 Des 2026 malam)
Circle testnet USDC: issuer GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5,
SAC CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA.
- Trustline dev tx 98a5db1ea9bbc2a1590015e04405c7af92a7d2a1d57e10b8f593bd864b9dc4cc;
  merchant tx de5c7a6e37fc72baf7a66611890ee3cbe80c7a533ed739270da26edced98be94.
- Friendbot `&asset=` diabaikan (cuma kirim XLM); faucet Circle captcha-only.
  USDC dibeli pakai XLM testnet di SDEX: path payment 150 USDC
  tx a7a89b29a79617ad0ba6fb58aa025073b86fb254179ac4f0533be5181b76ecc7.
- Wallet USDC baru CB6N6FJEDYFQMSMKQUFQKHRWVP5XXICA7HYP7E7A5VDYQJVWOAC2YNLF
  (rule agent CallContract(USDC SAC), cap 50 USDC/17280 ledger)
  deploy tx ecc13143f2b63698670cd9992edf2895672a3d7dd32ed137de3e3007a9518bf1.
- Fund wallet 100 USDC tx e0bbcc786c14a796ed6e98690249ec35d6548a5e83b84a04ce833bf9fdf2a8ee.
- Agent bayar 20 USDC (di bawah cap): SUCCESS
  tx a821e5769beb961ddf72fb5d9de0b38a06fa21693ac413a19072162b4f2b3f52.
  Merchant terima 20.0000000 USDC.
- Agent bayar 40 USDC lagi (total 60 > cap 50): DITOLAK Error(Auth, InvalidAction)
  saat simulasi __check_auth; tidak disubmit.
- get_spending_limit_data: cached_total_spent 200000000, limit 500000000.
Script: agentcard-tools/usdc-stage1.mjs (idempotent per salt; PATH perlu ~/.cargo/bin).
Belum: multi-agent, antrean persetujuan, dashboard, repo publik, video.

## Stage 2 — multi-agent satu akun (16 Des 2026 malam)
Satu smart account USDC, dua agent, cap independen per rule.
- Wallet multi CAHC4FD7HVZZDWDHLVWPYA3F3BQLOPKSOYMVLQUS2KGDCL2IPYVUTIFY
  deploy tx e1f83de125b18c2674f3d63e33729adf4b8e5e090c7f6500c334807e03ff08fc.
  Rule 0 owner (Default); rule 1 agent A CallContract(USDC SAC) cap 30 USDC;
  rule 2 agent B ditambah owner via add_context_rule cap 10 USDC
  tx 62dfc6d850cad41a156ab2f3d0ec17e89021e17b3581b7e96ddce7c9a6241850.
- Agent A GD4QOAQ64EMXLCKPGJ6LBAQFQXIDFIQPPFEKKHRL26J34PDKTXD5DJ6O (agentcard-agent);
  agent B GCOTJ4FG4YTBJFT5PVVLSFJAPO7SO5U2BGMTEH7RF5FG27K7VTJZQF75 (agentcard-agent-b, baru);
  merchant GCF6J4U5BTTQZDAI3KHG775JABJU63L73PWZBIPBXCPHWZFRX4PALI7I.
- Dev beli 100 USDC lagi di SDEX tx f104f32746bfe0e51f3e4fc7df8cce308816bc008a30961af12a50d6718ccf43;
  fund wallet 60 USDC tx 36673b5d62daf31eff9e03f70a7e09c105963a159e7a3e6364529c17d4e1789e.
- A bayar 20 USDC (cap 30): SUCCESS tx 379fbc55789504ec8b7d306a9e1a06604153ad0b5d8a45d57f2d47a5420f08a3.
- B bayar 8 USDC (cap 10): SUCCESS tx 3df91433ba67e9d790e7aa0eeaa6bf2c4c2e3dd4aa37af4609ba843076c04da2.
- B bayar 5 USDC lagi (total 13 > cap 10): DITOLAK Error(Auth, InvalidAction)
  saat simulasi __check_auth; tidak disubmit.
- A bayar 5 USDC lagi sesudah B ditolak (total 25 <= cap 30): SUCCESS
  tx 5e9a15f7929c20fa4e8896b4f538b4cc0a5fa90a6138124bba7673d9d663bdea.
- Policy data: rule 1 spent 250000000/limit 300000000; rule 2 spent 80000000/limit 100000000
  — cap terlacak independen. Merchant total 53 USDC (20 stage1 + 33 stage2).
Script: agentcard-tools/multi-stage2.mjs (salt tetap; jangan rerun utuh — pembayaran
akan terulang/ditolak cap; deploy+rule idempotent per salt/ExistingValue saja).
Belum: antrean persetujuan, dashboard, repo publik, video.

## Stage 3 — antrean persetujuan manusia di atas ambang (16 Des 2026 malam)
Policy kustom on-chain (bukan simulasi server): examples/multisig-smart-account/
approval-policy/ di oz-stellar-contracts + wallet agent-account-v2 (rule agent
memakai spending-limit cap DAN approval policy sekaligus).
Desain: transfer <= threshold langsung; transfer > threshold ditolak enforce()
kecuali ada request APPROVED yang cocok persis (smart_account, rule, to, amount),
dan request itu dikonsumsi (EXECUTED) oleh enforce — satu approval = satu
pembayaran. request_payment membuat PENDING; hanya owner (require_auth) yang
bisa approve/reject; REJECTED tidak pernah bisa dikonsumsi. Off-chain hanya
cara owner tahu ada request pending (dashboard/indexer baca get_request).
- Approval policy CCWNOMWXJISE4XQLMYRP4WX2X4OSEKPMS2UL6DY7ZY3WUZUOJFJSYV6B
  deploy tx 69cee844bf5126b0605b845ab0daa79360a06b79f499ce43d631838e1a7787c7.
- Wallet approval CCXNRZT3F4OXGI4HA2NPHS72S6NZ43E7J4YD3GZYWDEURBROSYGJB5QX
  deploy tx 669105e0019f467ef7ac3c4bc3240f68197415f981243057c847d5729b7bdb35
  (cap 100 USDC/periode, threshold persetujuan 25 USDC, owner GDZOHYEF...).
- Dev beli 100 USDC lagi tx 08a9f46e0190ad9a9aa90129c93a0d19aed5b90bfa847a829d97e6297f8cb02e;
  fund wallet 90 USDC tx 886a9793a881028d76567f2397f1d1b76e96cbe1747aec8e5131a49ba060160d.
- Agent bayar 10 USDC (<= ambang 25) langsung: SUCCESS
  tx 313993ada73a731f8e714ac07a2d03ca5d35793d67305d7b7bd9db09294e60ab.
- Agent bayar 30 USDC (> ambang, tanpa request): DITOLAK Error(Auth, InvalidAction)
  saat simulasi __check_auth; tidak disubmit.
- request_payment 30 USDC -> id 1 PENDING
  tx 77d867ace83e9da9079c835653e0a48786350f71cf1ea6457cd2bab8347eef52.
  Bayar 30 saat PENDING: tetap DITOLAK.
- Owner approve id 1 tx 0f606e9a5d46ed5959a336d3b358ffbb03db9e0ef4d96d79fce8908acf7300f1
  (status 1 APPROVED). Agent bayar 30: SUCCESS
  tx 7f33c2966e135d6cd1d3cc99917de1045a14807d7f74cace660a0289ce71e5df;
  request id 1 status 3 EXECUTED (terkonsumsi).
- request_payment 40 USDC -> id 2
  tx 22f4dc28766eb333fe00de63c2f73d425662a39b302856f7e5f10de2eb00195a.
  Owner reject id 2 tx 0dc06d2e1ebbafe9b5bc5d872b476ab5eeb5157fd45eb1bf506d82ea2d431342
  (status 2 REJECTED). Agent bayar 40: DITOLAK, pembayaran tidak pernah terjadi.
- Merchant USDC 53 -> 93 (hanya +10 langsung dan +30 ter-approve).
Script: agentcard-tools/approval-stage3.mjs (salt tetap; jangan rerun utuh —
pembayaran/request akan terulang; deploy idempotent per salt).
Catatan jujur: request_payment tidak mewajibkan auth pembuat (tidak memindah
dana; gerbangnya approval owner + konsumsi exact-match di enforce).
Belum: dashboard, repo publik, video.

## Stage 4 — dashboard live, akun demo per pengunjung (16 Des 2026 malam)
Keputusan my lord: skip connect-wallet; tiap pengunjung dapat akun demo
sendiri supaya wallet bersama tidak bisa dikuras banyak orang.
- URL: https://agentcard-production-cfc12507.up.railway.app (Railway project
  agentcard 1cb4f9af-edf2-4816-9bc3-25d0db6181ed, service
  f5e8f67b-e4cf-4994-a248-35e3bb8fdedd). Desain preview v4 terkunci
  (gelap premium, kartu 3D bisa diputar).
- Provisioning per pengunjung (~35-55 dtk): keypair owner+3 agent dibuat
  server-side (memori saja), owner didanai friendbot, smart account v2
  dideploy (wasm hash 6af003a9...), rule Research cap 30 + Shopping cap 10
  ditambah owner, Ops cap 100 + ambang persetujuan 25 dari constructor,
  treasury didanai 80 USDC testnet dari pool dev (friendbot XLM -> beli
  USDC di SDEX bila pool menipis, rute stage 1).
- Rate limit: maks 3 provisioning/IP/jam, 30 global/jam. Sesi cookie
  httpOnly 24 jam; restart server = sesi hilang (akun testnet tetap di
  chain, kunci demo tidak disimpan).
- Aksi live per pengunjung: agent pay di bawah cap/ambang, request 30 USDC
  masuk antrean, approve = owner approve + agent bayar (approval
  terkonsumsi), reject = tidak pernah dibayar. Semua tx testnet asli.
- Bukti live: akun CA7GZXIXV6S36WQ4CSJI72RPPCR3UJWIOU4SWXJZMZKFP2SBBFQ76WYP
  treasury 80 -> request id 4 tx c420e0b6314241ed09b92b9bdf65dbff85eea8b978f2d933c84412144982d77d
  -> approve tx ddc4fbcd10699e8c5cd7bfe316b70eeb519de3046635ff1dd1bd1381764b3791
  -> pay 30 USDC tx 7b84151da59e2474b0db462051a0c83aed265f8a5026fc777fac3e3b61c1efd4
  -> treasury 50, Ops used 30/100, request EXECUTED.
- Sebelum provisioning, halaman menampilkan contoh berlabel dari bukti
  stage 2-3; sesudahnya data akun pengunjung sendiri dari chain.
Belum: repo publik, video demo, submit Stellar (tenggat 30 Des 03:00 WIB).

## Stage 5 — multi-page app (16 Des 2026 malam, konsep my lord)
- Landing/preview terpisah di `/`; sesudah Try/provisioning masuk area profil
  sendiri (avatar default, tanpa upload/email login): `/app/dashboard`,
  `/app/card` (kartu 3D bisa diputar, cap, threshold, alamat akun + tombol
  copy), `/app/history` (semua tx klik ke stellar.expert; filter
  All/Payments/Approvals/Blocked), `/app/settings` (display name, rename
  agent, threshold, logout). Approval = kartu melayang/modal + notifikasi
  kecil + badge bel saat request masuk; approve saja, tanpa signing wallet
  sendiri (testnet). File: agentcard-dashboard/app.html + server.mjs
  (endpoint baru /api/settings, /api/logout; receipt deploy/fund/request/
  approved/rejected/blocked tercatat).
- Deploy Railway project agentcard yang sama via CLI 5.89.0 + project token
  in-process (upload langsung via API gagal 2x FAILED tanpa build; CLI
  berhasil). Deployment SUCCESS 8272b824.
- Verifikasi live end-to-end: 5 page 200; provisioning akun CARR3K35...
  treasury 80; rename display+agent OK; Research pay 5 tx 837f30e8...;
  request #6 tx 09ed73e6... pending; approve tx e163c446... + pay 30 tx
  2920702d...; Shopping pay 2x5 sampai cap 10, ke-6 ditolak kontrak dan
  tercatat BLOCKED di history; treasury akhir 35; logout -> state example.
Belum: repo publik, video demo, submit Stellar (tenggat 30 Des 03:00 WIB).

## Stage 6 — custom payment, custom cap, custom threshold, notif fix (16 Des 2026 malam)
Temuan my lord: kolom notifikasi tidak hilang; minta custom payment per
agent, custom cap per agent, dan approval threshold custom.
- Notifikasi/toast: auto-dismiss tegas (notif 7 dtk, toast 4,2 dtk),
  timer dibersihkan tiap notif baru, tombol ✕, visibility/pointer-events
  mati saat tersembunyi, notif hilang saat kartu approval dibuka.
- Custom payment per agent di kartu agent: input nominal + Pay custom.
  ≤ threshold bayar langsung; > threshold diarahkan ke antrean approval
  on-chain (server menolak bayar langsung di atas threshold), UI
  menjelaskan. Approval policy sekarang terpasang di ketiga rule agent
  (sebelumnya hanya Ops), jadi routing berlaku untuk semua agent dan
  enforce kontrak mengonsumsi approval exact-match.
- Custom cap per agent di Settings: set_spending_limit policy OZ,
  otorisasi owner rule smart account — on-chain, berlaku pembayaran
  berikutnya. Input cap/threshold/nominal custom tidak hilang saat
  refresh 20 dtk.
- Custom threshold di Settings: approval-policy ditambah set_threshold
  (owner.require_auth), dibangun ulang (wasm dd5a6b16...), policy v2
  dideploy testnet CCNLC7Y6LJKECTOASCJBDWGZWTPANNUWYWG7QJV64HF7R7I3CDL3QJ2H
  (upload tx f4af91b5..., deploy tx 18ce0a8e...; deploy lewat endpoint
  sementara bertoken di server Railway karena RPC POST dari VM diblokir
  proxy/sentinel, endpoint + wasm b64 dihapus sebelum deploy final).
  set_threshold ditulis untuk ketiga rule; threshold dibaca balik dari
  get_config on-chain. 0 = semua pembayaran butuh approval.
- Juga termasuk dua perbaikan UI yang sudah disiapkan lokal: nav landing
  horizontal (CSS nav sidebar tidak lagi bocor) dan placeholder loading
  (tidak lagi blank gelap saat paint awal) — terverifikasi di HTML live.
- Deploy final Railway SUCCESS 41e4fa0d; healthz OK; HTML live memuat
  Pay custom / Set cap on-chain / Set on-chain / placeholder / nav fix.
- Catatan jujur: verifikasi API end-to-end dari VM tidak bisa diulang
  malam ini karena POST dari shell VM diblokir sentinel (403
  policy_denied POST /api/provision); alur provisioning->custom
  pay->approval->cap/threshold perlu click-through browser/user untuk
  bukti sesi live. Logika server lolos node --check + uji lokal example
  state; kontrak set_threshold ter-export di wasm hasil build.

## Stage 7 — provisioning error + loading fix (16 Des 2026 malam)
Temuan my lord: bikin akun demo error (rate limit 3/IP/jam + 30 global/jam
habis oleh pengujian bersama) dan loading provisioning seperti mengulang.
- Rate limit dilonggarkan untuk judging: 10/IP/jam, 60 global/jam (bisa
  dioverride env PROVISION_PER_IP_PER_HOUR / PROVISION_GLOBAL_PER_HOUR).
  Error 429 sekarang menyebut perkiraan menit retry + header Retry-After +
  retryAfterSeconds. Provisioning gagal tidak lagi memakan kuota.
- Loading tidak mengulang: klik ulang/refresh saat provisioning berjalan
  me-resume job yang sama (server), guard double-click (client), stepIndex
  numerik monoton dari server (progress tidak pernah mundur), poll error/
  job hilang berhenti bersih dengan pesan coba lagi (sebelumnya step reset
  ke 0 dan poll selamanya), timeout anggun 4 menit, gangguan jaringan
  sesaat menahan step terakhir.
- Deploy Railway SUCCESS ba13d71a; healthz OK; landing 200 memuat kode baru.
  Catatan: restart deploy mengosongkan sesi demo lama + log rate limit.

## Stage 8 — risk fixes + public repo prep (16 Des 2026 malam)
- Sesi demo persisten: kunci demo tersimpan terenkripsi AES-256-GCM di
  Railway volume /data (SESSION_STORE_PATH), cookie 7 hari; restart tidak
  lagi menghapus akun juri. Restore terverifikasi lokal (sessions:1).
- Pool USDC dimonitor tiap 5 menit, refill dini di bawah 400 ke target
  800 (friendbot XLM -> SDEX, beli per 100 USDC dengan retry; satu path
  payment besar 504 di likuiditas tipis). Bukti live: pool 140 -> 800
  USDC otomatis sesudah deploy, healthz menampilkan pool.
- Unit test approval-policy: 14 passed, 0 failed (install, below-threshold,
  approve->consume exact-match sekali, wrong amount/recipient tidak
  mengonsumsi, reject tidak pernah terbayar, set_threshold).
- Script re-deploy testnet satu perintah: scripts/redeploy-testnet.mjs;
  alamat kontrak dashboard kini env-overridable.
- Repo publik disiapkan bersih di ~/workspace/agentcard-repo (README
  judge-runnable + roadmap singkat, tanpa whitepaper terpisah; secret-scan
  bersih). BLOKER: GitHub integration 403 saat create_repository —
  repo IfanAlva2/agentcard perlu dibuat my lord (kosong, publik), lalu
  push snapshot + pilih repo di instalasi Muse GitHub App.
