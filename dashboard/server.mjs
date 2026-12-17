// AgentCard dashboard — live Stellar testnet demo, per-visitor demo accounts.
// Design: approved preview v4. Each visitor gets their OWN smart account
// (own agents/caps/approval queue) provisioned server-side with testnet
// keys held server-side only, persisted encrypted at rest (AES-256-GCM) so a
// Railway restart does not lose a judge's demo account. No shared wallet to
// drain. Testnet only — never put mainnet keys in this store.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import {
  rpc, Horizon, TransactionBuilder, Operation, Keypair, Networks, BASE_FEE,
  Address, Asset, nativeToScVal, xdr, hash, scValToNative,
} from "@stellar/stellar-sdk";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 8080;
const server = new rpc.Server("https://soroban-testnet.stellar.org");
const horizon = new Horizon.Server("https://horizon-testnet.stellar.org");

const USDC_ISSUER = process.env.USDC_ISSUER || "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const USDC_SAC = process.env.USDC_SAC || "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";
const SPENDING_POLICY = process.env.SPENDING_POLICY || "CASYN52FT3YURHLLMGPU53TL2EE3N7GPH47334X6U5YCY6XULSRJBUI3";
const APPROVAL_POLICY = process.env.APPROVAL_POLICY || "CCNLC7Y6LJKECTOASCJBDWGZWTPANNUWYWG7QJV64HF7R7I3CDL3QJ2H"; // v2: owner set_threshold
const VERIFIER = process.env.VERIFIER || "CCRDGPXEMUYMJF23MLDO3L64MPRD3BOMPQSYCQONTZCGZ2HVVLVMR76D";
const MERCHANT = process.env.MERCHANT || "GCF6J4U5BTTQZDAI3KHG775JABJU63L73PWZBIPBXCPHWZFRX4PALI7I";
const WALLET_WASM_HASH = process.env.WALLET_WASM_HASH || "6af003a99160f325f78cc3e6a9db6d5223157da7d503e8f1feca902c39bc5525";
const THRESHOLD_USDC = 25;
const DEMO_REQUEST_USDC = 30;
const FUND_USDC = 80;
const usdcAsset = new Asset("USDC", USDC_ISSUER);

const fee = process.env.FEE_SECRET ? Keypair.fromSecret(process.env.FEE_SECRET) : null;
const simSource = fee ? fee.publicKey() : MERCHANT;
const toUsdc = (s) => Number(BigInt(s)) / 1e7;
const stroops = (usdc) => BigInt(Math.round(usdc * 1e7));

// ---------- chain helpers ----------
async function simulate(contract, fn, args) {
  const acct = await server.getAccount(simSource);
  const tx = new TransactionBuilder(acct, { fee: BASE_FEE, networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.invokeContractFunction({ contract, function: fn, args }))
    .setTimeout(60).build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error(sim.error.split("\n")[0]);
  return scValToNative(sim.result.retval);
}

async function simulateRaw(contract, fn, args) {
  const acct = await horizon.loadAccount(simSource);
  const tx = new TransactionBuilder(acct, { fee: BASE_FEE, networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.invokeContractFunction({ contract, function: fn, args }))
    .setTimeout(60).build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error(sim.error.split("\n")[0]);
  return sim.result.retval;
}

async function submit(op, signer) {
  const account = await server.getAccount(signer.publicKey());
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: Networks.TESTNET })
    .addOperation(op).setTimeout(120).build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error("sim: " + sim.error.split("\n")[0]);
  const ready = rpc.assembleTransaction(tx, sim).build();
  ready.sign(signer);
  const sent = await server.sendTransaction(ready);
  const res = await server.pollTransaction(sent.hash, { attempts: 30 });
  if (res.status !== "SUCCESS") throw new Error("tx failed " + sent.hash);
  return { hash: sent.hash, retval: res.returnValue ? scValToNative(res.returnValue) : null, res };
}

const signerVal = (kp) => xdr.ScVal.scvVec([
  xdr.ScVal.scvSymbol("External"), new Address(VERIFIER).toScVal(),
  xdr.ScVal.scvBytes(kp.rawPublicKey()),
]);

// Invoke a contract authorized by a smart-account context rule.
async function walletInvoke(wallet, contract, fn, args, ruleId, signerKp) {
  const op = (auth) => Operation.invokeContractFunction({
    contract, function: fn, args, ...(auth ? { auth } : {}),
  });
  const build = async (o) => new TransactionBuilder(await server.getAccount(fee.publicKey()),
    { fee: BASE_FEE, networkPassphrase: Networks.TESTNET }).addOperation(o).setTimeout(120).build();
  const sim1 = await server.simulateTransaction(await build(op()));
  if (rpc.Api.isSimulationError(sim1)) throw new Error("sim1: " + sim1.error.split("\n")[0]);
  const entry = sim1.result.auth.find((a) => a.credentials().switch().name === "sorobanCredentialsAddress"
    && Address.fromScAddress(a.credentials().address().address()).toString() === wallet);
  if (!entry) throw new Error("no wallet auth entry");
  const creds = entry.credentials().address();
  creds.signatureExpirationLedger((await server.getLatestLedger()).sequence + 60);
  const signaturePayload = hash(xdr.HashIdPreimage.envelopeTypeSorobanAuthorization(
    new xdr.HashIdPreimageSorobanAuthorization({
      networkId: hash(Buffer.from(Networks.TESTNET)), nonce: creds.nonce(),
      signatureExpirationLedger: creds.signatureExpirationLedger(),
      invocation: entry.rootInvocation(),
    })).toXDR());
  const ruleIds = xdr.ScVal.scvVec([xdr.ScVal.scvU32(ruleId)]);
  const preimage = xdr.ScVal.scvMap([
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("account"), val: new Address(wallet).toScVal() }),
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("context_rule_ids"), val: ruleIds }),
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("signature_payload"), val: xdr.ScVal.scvBytes(signaturePayload) }),
  ]);
  const digest = hash(preimage.toXDR());
  creds.signature(xdr.ScVal.scvMap([
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("context_rule_ids"), val: ruleIds }),
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("signers"), val: xdr.ScVal.scvMap([
      new xdr.ScMapEntry({ key: signerVal(signerKp), val: xdr.ScVal.scvBytes(signerKp.sign(digest)) }),
    ]) }),
  ]));
  const tx = await build(op([entry]));
  const sim2 = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim2)) {
    throw new Error("rejected by contract: " +
      (sim2.error.match(/Error\([A-Za-z]+, [^)]+\)/g)?.join(" ") ?? sim2.error.split("\n")[0]));
  }
  const ready = rpc.assembleTransaction(tx, sim2).build();
  ready.sign(fee);
  const sent = await server.sendTransaction(ready);
  const res = await server.pollTransaction(sent.hash, { attempts: 30 });
  if (res.status !== "SUCCESS") throw new Error("tx failed " + sent.hash);
  return { hash: sent.hash, retval: res.returnValue ? scValToNative(res.returnValue) : null };
}

async function devBalances() {
  const a = await horizon.loadAccount(fee.publicKey());
  const get = (code) => parseFloat(a.balances.find((b) => (b.asset_code || "XLM") === code)?.balance ?? "0");
  return { usdc: get("USDC"), xlm: get("XLM") };
}

// Testnet faucet route from stage 1: friendbot XLM -> buy USDC on SDEX.
async function ensureDevUsdc(needed) {
  let bal = await devBalances();
  if (bal.usdc >= needed) return;
  if (bal.xlm < 3500) {
    await fetch(`https://friendbot.stellar.org/?addr=${fee.publicKey()}`).catch(() => {});
    bal = await devBalances();
  }
  // Buy in 100-USDC chunks: one huge path payment against thin testnet
  // SDEX liquidity times out (504) and refills nothing.
  let remaining = Math.max(100, Math.ceil(needed - bal.usdc));
  while (remaining > 0) {
    const buy = Math.min(100, remaining);
    let lastErr = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const acct = await horizon.loadAccount(fee.publicKey());
        const tx = new TransactionBuilder(acct, { fee: BASE_FEE, networkPassphrase: Networks.TESTNET })
          .addOperation(Operation.pathPaymentStrictReceive({
            sendAsset: Asset.native(), sendMax: String(buy * 30),
            destination: fee.publicKey(), destAsset: usdcAsset, destAmount: String(buy), path: [],
          })).setTimeout(120).build();
        tx.sign(fee);
        await horizon.submitTransaction(tx);
        lastErr = null; break;
      } catch (e) { lastErr = e; await new Promise((r) => setTimeout(r, 3000)); }
    }
    if (lastErr) throw lastErr;
    remaining -= buy;
  }
}

// ---------- USDC pool monitoring + early refill ----------
// Provisioning depends on the dev pool; refill early (well before empty) on
// a timer instead of discovering an empty pool at a judge's first click.
const POOL_LOW_USDC = Number(process.env.POOL_LOW_USDC || 400);
const POOL_TARGET_USDC = Number(process.env.POOL_TARGET_USDC || 800);
let poolState = { usdc: null, xlm: null, checkedAt: null, refilling: false, lastError: null };
async function checkPool(refill = true) {
  if (!fee) return poolState;
  try {
    const bal = await devBalances();
    poolState = { ...poolState, usdc: bal.usdc, xlm: bal.xlm, checkedAt: new Date().toISOString(), lastError: null };
    if (refill && bal.usdc < POOL_LOW_USDC && !poolState.refilling) {
      poolState.refilling = true;
      console.log(`pool low (${bal.usdc} USDC < ${POOL_LOW_USDC}); refilling to ${POOL_TARGET_USDC}`);
      enqueue(() => ensureDevUsdc(POOL_TARGET_USDC))
        .then(async () => { const b = await devBalances(); poolState.usdc = b.usdc; poolState.xlm = b.xlm; poolState.checkedAt = new Date().toISOString(); console.log(`pool refilled: ${b.usdc} USDC`); })
        .catch((e) => { poolState.lastError = String(e.message || e).slice(0, 200); console.error("pool refill failed:", poolState.lastError); })
        .finally(() => { poolState.refilling = false; });
    }
  } catch (e) {
    poolState.lastError = String(e.message || e).slice(0, 200);
  }
  return poolState;
}

// ---------- sessions & rate limits ----------
const sessions = new Map(); // id -> session (keys server-side only)

// Persistent demo sessions: encrypted at rest so a restart (deploy, crash)
// does not lose a judge's account mid-evaluation. Key from
// SESSION_ENCRYPTION_KEY, falling back to FEE_SECRET (both server env only).
// Store path: SESSION_STORE_PATH — point it at a Railway volume mount in
// production; default is ./data next to the server. Testnet demo keys only.
const SESSION_STORE_PATH = process.env.SESSION_STORE_PATH || path.join(DIR, "data", "sessions.enc.json");
const SESSION_TTL_MS = 7 * 24 * 3600_000;
const sessionKey = crypto.createHash("sha256")
  .update(process.env.SESSION_ENCRYPTION_KEY || process.env.FEE_SECRET || "agentcard-testnet-demo-only")
  .digest();
function serializeSession(s) {
  return { id: s.id, ready: s.ready, wallet: s.wallet, deployTx: s.deployTx, fundTx: s.fundTx,
    threshold: s.threshold, createdAt: s.createdAt, displayName: s.displayName,
    agentNames: s.agentNames, requestIds: s.requestIds, requestMeta: s.requestMeta,
    receipts: s.receipts, ownerSecret: s.owner.secret(),
    agents: Object.fromEntries(Object.entries(s.agents).map(([k, a]) =>
      [k, { name: a.name, rule: a.rule, cap: a.cap, secret: a.kp.secret() }])) };
}
function persistSessions() {
  try {
    const ready = [...sessions.values()].filter((s) => s.ready && s.owner && s.agents);
    const plain = Buffer.from(JSON.stringify(ready.map(serializeSession)), "utf8");
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", sessionKey, iv);
    const data = Buffer.concat([cipher.update(plain), cipher.final()]);
    const blob = JSON.stringify({ v: 1, iv: iv.toString("base64"),
      tag: cipher.getAuthTag().toString("base64"), data: data.toString("base64") });
    fs.mkdirSync(path.dirname(SESSION_STORE_PATH), { recursive: true });
    const tmp = SESSION_STORE_PATH + ".tmp";
    fs.writeFileSync(tmp, blob, { mode: 0o600 });
    fs.renameSync(tmp, SESSION_STORE_PATH);
  } catch (e) { console.error("session persist failed:", String(e.message || e).slice(0, 200)); }
}
function loadSessions() {
  try {
    const blob = JSON.parse(fs.readFileSync(SESSION_STORE_PATH, "utf8"));
    const decipher = crypto.createDecipheriv("aes-256-gcm", sessionKey, Buffer.from(blob.iv, "base64"));
    decipher.setAuthTag(Buffer.from(blob.tag, "base64"));
    const plain = Buffer.concat([decipher.update(Buffer.from(blob.data, "base64")), decipher.final()]);
    let restored = 0;
    for (const raw of JSON.parse(plain.toString("utf8"))) {
      if (Date.now() - (raw.createdAt || 0) > SESSION_TTL_MS) continue;
      const session = { ...raw, owner: Keypair.fromSecret(raw.ownerSecret),
        agents: Object.fromEntries(Object.entries(raw.agents).map(([k, a]) =>
          [k, { name: a.name, rule: a.rule, cap: a.cap, kp: Keypair.fromSecret(a.secret) }])) };
      delete session.ownerSecret;
      sessions.set(session.id, session); restored++;
    }
    if (restored) console.log(`restored ${restored} demo session(s) from encrypted store`);
  } catch (e) {
    if (e.code !== "ENOENT") console.error("session load failed (starting fresh):", String(e.message || e).slice(0, 200));
  }
}
const jobs = new Map();
const provisionLog = []; // {ip, at}
const HOUR = 3600_000;
// Judging-friendly limits: shared testing / venue NAT exhausted the old
// 3-per-IP + 30-global caps. Per-IP still stops abuse; the global cap is
// what protects the testnet USDC pool (provisioning is serialized anyway).
const PROVISION_PER_IP_PER_HOUR = Number(process.env.PROVISION_PER_IP_PER_HOUR || 10);
const PROVISION_GLOBAL_PER_HOUR = Number(process.env.PROVISION_GLOBAL_PER_HOUR || 60);

function rateLimitInfo(ip) {
  const now = Date.now();
  while (provisionLog.length && now - provisionLog[0].at > HOUR) provisionLog.shift();
  const mine = provisionLog.filter((e) => e.ip === ip);
  let retryAfterSeconds = 0;
  if (PROVISION_PER_IP_PER_HOUR > 0 && mine.length >= PROVISION_PER_IP_PER_HOUR) {
    retryAfterSeconds = Math.max(retryAfterSeconds,
      Math.ceil((mine[0].at + HOUR - now) / 1000));
  }
  if (PROVISION_GLOBAL_PER_HOUR > 0 && provisionLog.length >= PROVISION_GLOBAL_PER_HOUR) {
    retryAfterSeconds = Math.max(retryAfterSeconds,
      Math.ceil((provisionLog[0].at + HOUR - now) / 1000));
  }
  return { limited: retryAfterSeconds > 0, retryAfterSeconds };
}

let writeChain = Promise.resolve();
function enqueue(fn) {
  const run = writeChain.then(fn, fn);
  writeChain = run.catch(() => {});
  return run;
}

async function provision(session, step) {
  step("Creating your demo keys", 0);
  session.owner = Keypair.random();
  session.agents = {
    ops: { name: "Ops Agent", kp: Keypair.random(), rule: 1, cap: 50 },
    research: { name: "Research Agent", kp: Keypair.random(), rule: 2, cap: 30 },
    shopping: { name: "Shopping Agent", kp: Keypair.random(), rule: 3, cap: 10 },
  };
  step("Funding your owner wallet from the testnet faucet", 1);
  await fetch(`https://friendbot.stellar.org/?addr=${session.owner.publicKey()}`);
  await ensureDevUsdc(FUND_USDC + 20);

  step("Deploying your smart account", 2);
  const salt = hash(Buffer.from("agentcard-visitor-" + session.id));
  const create = await submit(Operation.createCustomContract({
    address: new Address(fee.publicKey()),
    wasmHash: Buffer.from(WALLET_WASM_HASH, "hex"), salt,
    constructorArgs: [
      signerVal(session.owner), signerVal(session.agents.ops.kp),
      new Address(USDC_SAC).toScVal(), new Address(SPENDING_POLICY).toScVal(),
      new Address(APPROVAL_POLICY).toScVal(),
      nativeToScVal(stroops(THRESHOLD_USDC), { type: "i128" }),
      new Address(session.owner.publicKey()).toScVal(),
      nativeToScVal(stroops(50), { type: "i128" }),
      nativeToScVal(17280, { type: "u32" }), nativeToScVal(120960, { type: "u32" }),
    ],
  }), fee);
  session.wallet = Address.fromScAddress(create.res.returnValue.address()).toString();
  session.deployTx = create.hash;

  for (const key of ["research", "shopping"]) {
    const a = session.agents[key];
    step(`Setting ${a.name} cap (${a.cap} USDC)`, 3);
    const latest = (await server.getLatestLedger()).sequence;
    const params = xdr.ScVal.scvMap([
      new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("period_ledgers"), val: nativeToScVal(17280, { type: "u32" }) }),
      new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("spending_limit"), val: nativeToScVal(stroops(a.cap), { type: "i128" }) }),
    ]);
    const approvalParams = xdr.ScVal.scvMap([
      new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("owner"), val: new Address(session.owner.publicKey()).toScVal() }),
      new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("threshold"), val: nativeToScVal(stroops(session.threshold ?? THRESHOLD_USDC), { type: "i128" }) }),
    ]);
    await walletInvoke(session.wallet, session.wallet, "add_context_rule", [
      xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("CallContract"), new Address(USDC_SAC).toScVal()]),
      xdr.ScVal.scvString(key),
      nativeToScVal(latest + 120960, { type: "u32" }),
      xdr.ScVal.scvVec([signerVal(a.kp)]),
      // Soroban map keys must be in sorted order or the host rejects the
      // call with Error(Object, InvalidInput). Address keys sort by their
      // raw contract-id bytes, not by the strkey text — sort explicitly so
      // an env-overridden policy address cannot silently break provisioning.
      xdr.ScVal.scvMap([
        [APPROVAL_POLICY, approvalParams],
        [SPENDING_POLICY, params],
      ].sort((a, b) => Buffer.compare(
        Buffer.from(new Address(a[0]).toScVal().address().contractId()),
        Buffer.from(new Address(b[0]).toScVal().address().contractId())))
        .map(([addr, val]) => new xdr.ScMapEntry({ key: new Address(addr).toScVal(), val }))),
    ], 0, session.owner);
  }

  step(`Funding your treasury with ${FUND_USDC} testnet USDC`, 4);
  const fund = await submit(Operation.invokeContractFunction({
    contract: USDC_SAC, function: "transfer",
    args: [new Address(fee.publicKey()).toScVal(), new Address(session.wallet).toScVal(),
      nativeToScVal(stroops(FUND_USDC), { type: "i128" })],
  }), fee);
  session.fundTx = fund.hash;
  session.receipts.push(
    { title: "Your smart account was created", hash: session.deployTx, kind: "deploy", at: Date.now() },
    { title: "Treasury funded with demo USDC", amount: FUND_USDC, hash: fund.hash, kind: "fund", at: Date.now() });
  session.ready = true;
  step("Your AgentCard is live", 5);
}

async function spending(wallet, rule) {
  const d = await simulate(SPENDING_POLICY, "get_spending_limit_data",
    [nativeToScVal(rule, { type: "u32" }), new Address(wallet).toScVal()]);
  return { used: toUsdc(d.cached_total_spent), cap: toUsdc(d.spending_limit) };
}

const agentName = (session, key, fallback) =>
  (session.agentNames && session.agentNames[key]) || fallback;

async function sessionState(session) {
  const [bal, research, shopping, ops] = await Promise.all([
    simulate(USDC_SAC, "balance", [new Address(session.wallet).toScVal()]),
    spending(session.wallet, 2), spending(session.wallet, 3), spending(session.wallet, 1),
  ]);
  const requests = [];
  for (const id of session.requestIds) {
    const r = await simulate(APPROVAL_POLICY, "get_request",
      [nativeToScVal(BigInt(id), { type: "u64" })]);
    const meta = (session.requestMeta || {})[id] || { agent: "ops" };
    requests.push({ id, amount: toUsdc(r.amount), status: Number(r.status),
      agent: meta.agent, agentName: agentName(session, meta.agent,
        (session.agents[meta.agent] || {}).name || "Agent") });
  }
  let threshold = session.threshold ?? THRESHOLD_USDC;
  try {
    const cfg = await simulate(APPROVAL_POLICY, "get_config",
      [new Address(session.wallet).toScVal(), nativeToScVal(1, { type: "u32" })]);
    threshold = toUsdc(cfg.threshold);
    session.threshold = threshold;
  } catch {}
  return {
    mode: "live", network: "Stellar testnet", threshold, merchant: MERCHANT,
    wallet: session.wallet, owner: session.owner.publicKey(),
    displayName: session.displayName || "Demo User",
    deployTx: session.deployTx || null, fundTx: session.fundTx || null,
    createdAt: session.createdAt,
    treasury: { total: toUsdc(bal) },
    agents: [
      { key: "research", name: agentName(session, "research", "Research Agent"), ...research },
      { key: "shopping", name: agentName(session, "shopping", "Shopping Agent"), ...shopping },
      { key: "ops", name: agentName(session, "ops", "Ops Agent"), ...ops },
    ],
    // Status 1 = approved but not yet executed (payment failed after the
    // approve tx). Keep it in the queue so the user can tap Approve again
    // to execute it instead of it vanishing while still unpaid.
    requests, pending: requests.filter((r) => r.status === 0 || r.status === 1),
    receipts: session.receipts.slice().reverse(),
    fetchedAt: new Date().toISOString(),
  };
}

const EXAMPLE_STATE = {
  mode: "example", network: "Stellar testnet", threshold: THRESHOLD_USDC, merchant: MERCHANT,
  treasury: { total: 77 },
  agents: [
    { key: "research", name: "Research Agent", used: 25, cap: 30 },
    { key: "shopping", name: "Shopping Agent", used: 8, cap: 10 },
    { key: "ops", name: "Ops Agent", used: 40, cap: 50 },
  ],
  requests: [], pending: [], receipts: [],
};

// ---------- actions ----------
function parseAmount(value, label = "amount", min = 0.01, max = 1000) {
  const n = Number(value);
  if (!Number.isFinite(n)) throw new Error(`${label} must be a number`);
  const rounded = Math.round(n * 100) / 100;
  if (rounded < min || rounded > max) {
    throw new Error(`${label} must be between ${min} and ${max} USDC`);
  }
  return rounded;
}

async function agentPay(session, key, amount, requestId = null) {
  const a = session.agents[key];
  if (!a) throw new Error("unknown agent");
  const amt = parseAmount(amount);
  const name = agentName(session, key, a.name);
  let r;
  try {
    r = await walletInvoke(session.wallet, USDC_SAC, "transfer", [
      new Address(session.wallet).toScVal(), new Address(MERCHANT).toScVal(),
      nativeToScVal(stroops(amt), { type: "i128" }),
    ], a.rule, a.kp);
  } catch (e) {
    if (/rejected by contract/.test(e.message)) {
      session.receipts.push({ title: `Blocked: ${name} tried to pay ${amt} USDC`,
        amount: amt, hash: null, kind: "blocked", at: Date.now() });
    }
    throw e;
  }
  session.receipts.push({ title: `${name} paid`, amount: amt, hash: r.hash, kind: "paid", at: Date.now(), agent: key, ...(requestId ? { requestId } : {}) });
  return { hash: r.hash, amount: amt, agent: name };
}

async function checkPayable(session, key, amt) {
  const a = session.agents[key];
  const [sp, bal] = await Promise.all([
    spending(session.wallet, a.rule),
    simulate(USDC_SAC, "balance", [new Address(session.wallet).toScVal()]),
  ]);
  if (amt > sp.cap - sp.used + 1e-9) {
    throw new Error(`${agentName(session, key, a.name)} has ${Math.max(sp.cap - sp.used, 0).toFixed(2)} USDC of cap left — raise the cap or lower the amount`);
  }
  if (amt > toUsdc(bal) + 1e-9) throw new Error("treasury balance is too low for that payment");
}

async function createRequest(session, key = "ops", amount = DEMO_REQUEST_USDC) {
  const a = session.agents[key];
  if (!a) throw new Error("unknown agent");
  const amt = parseAmount(amount);
  const threshold = session.threshold ?? THRESHOLD_USDC;
  if (amt <= threshold) throw new Error(`amount must be above your ${threshold} USDC approval threshold`);
  await checkPayable(session, key, amt);
  const r = await submit(Operation.invokeContractFunction({
    contract: APPROVAL_POLICY, function: "request_payment",
    args: [new Address(session.wallet).toScVal(), nativeToScVal(a.rule, { type: "u32" }),
      new Address(MERCHANT).toScVal(),
      nativeToScVal(stroops(amt), { type: "i128" })],
  }), fee);
  const id = Number(r.retval);
  session.requestIds.push(id);
  session.requestMeta = session.requestMeta || {};
  session.requestMeta[id] = { agent: key };
  const name = agentName(session, key, a.name);
  session.receipts.push({ title: `${name} requested approval (#${id})`,
    amount: amt, hash: r.hash, kind: "request", at: Date.now(), requestId: id, agent: key });
  return { id, hash: r.hash, amount: amt, agent: name, routed: "approval" };
}

// Custom payment: at/below threshold pays instantly; above threshold is
// routed to the on-chain approval queue instead of paying directly.
async function customPay(session, key, amount) {
  const amt = parseAmount(amount);
  const threshold = session.threshold ?? THRESHOLD_USDC;
  if (amt > threshold) return createRequest(session, key, amt);
  return { ...(await agentPay(session, key, amt)), routed: "paid" };
}

async function decide(session, id, approve) {
  if (!session.requestIds.includes(id)) throw new Error("not your request");
  const meta = (session.requestMeta || {})[id] || { agent: "ops" };
  const req = await simulate(APPROVAL_POLICY, "get_request",
    [nativeToScVal(BigInt(id), { type: "u64" })]);
  const status = Number(req.status);
  if (status !== 0 && status !== 1) throw new Error("request is not pending");
  const amount = toUsdc(req.amount);
  if (!approve) {
    if (status === 1) throw new Error("request already approved — tap Approve to execute the payment");
    const rj = await submit(Operation.invokeContractFunction({
      contract: APPROVAL_POLICY, function: "reject",
      args: [nativeToScVal(BigInt(id), { type: "u64" })],
    }), session.owner);
    session.receipts.push({ title: "Request rejected by you", amount, hash: rj.hash, kind: "rejected", at: Date.now(), requestId: id, agent: meta.agent });
    return { action: "rejected", id, amount, rejectTx: rj.hash };
  }
  await checkPayable(session, meta.agent, amount);
  let approveTx = null;
  if (status === 0) {
    const ap = await submit(Operation.invokeContractFunction({
      contract: APPROVAL_POLICY, function: "approve",
      args: [nativeToScVal(BigInt(id), { type: "u64" })],
    }), session.owner);
    approveTx = ap.hash;
    session.receipts.push({ title: "Request approved by you", amount, hash: ap.hash, kind: "approved", at: Date.now(), requestId: id, agent: meta.agent });
  }
  // If this payment fails, the request stays APPROVED on-chain and the
  // queue keeps showing it (status 1) so Approve can be retried — the
  // approval is exact-match and consumed once, so retry cannot double-pay.
  const pay = await agentPay(session, meta.agent, amount, id);
  return { action: "approved+paid", id, amount, approveTx, payTx: pay.hash };
}

// Custom cap: set_spending_limit on the spending policy, authorized by the
// smart account owner rule — enforced on-chain from the next payment.
async function setCap(session, key, cap) {
  const a = session.agents[key];
  if (!a) throw new Error("unknown agent");
  const amt = parseAmount(cap, "cap", 0.01, 1000);
  const ruleVal = await simulateRaw(session.wallet, "get_context_rule",
    [nativeToScVal(a.rule, { type: "u32" })]);
  const r = await walletInvoke(session.wallet, SPENDING_POLICY, "set_spending_limit", [
    nativeToScVal(stroops(amt), { type: "i128" }), ruleVal,
    new Address(session.wallet).toScVal(),
  ], 0, session.owner);
  a.cap = amt;
  const name = agentName(session, key, a.name);
  session.receipts.push({ title: `${name} cap set to ${amt} USDC`, amount: amt,
    hash: r.hash, kind: "settings", at: Date.now() });
  return { agent: name, cap: amt, hash: r.hash };
}

// Custom approval threshold: set_threshold on the approval policy for every
// agent rule, owner-authorized — enforced on-chain.
async function setThreshold(session, threshold) {
  const amt = parseAmount(threshold, "threshold", 0, 1000);
  const hashes = [];
  try {
    for (const key of ["ops", "research", "shopping"]) {
      const a = session.agents[key];
      const r = await submit(Operation.invokeContractFunction({
        contract: APPROVAL_POLICY, function: "set_threshold",
        args: [new Address(session.wallet).toScVal(),
          nativeToScVal(a.rule, { type: "u32" }),
          nativeToScVal(stroops(amt), { type: "i128" })],
      }), session.owner);
      hashes.push(r.hash);
    }
  } catch (e) {
    // Partial failure: some rules may already carry the new threshold.
    // Re-sync the session value from chain so payment routing never uses
    // a stale threshold that disagrees with the contract.
    try {
      const cfg = await simulate(APPROVAL_POLICY, "get_config",
        [new Address(session.wallet).toScVal(), nativeToScVal(1, { type: "u32" })]);
      session.threshold = toUsdc(cfg.threshold);
    } catch {}
    throw e;
  }
  session.threshold = amt;
  session.receipts.push({ title: `Approval threshold set to ${amt} USDC`, amount: amt,
    hash: hashes[0], kind: "settings", at: Date.now() });
  return { threshold: amt, hashes };
}

// ---------- page ----------
// Multi-page app (landing + /app/dashboard|card|history|settings), one
// self-contained HTML file; routing is client-side over real paths.
function page() {
  return fs.readFileSync(path.join(DIR, "app.html"), "utf8");
}

// ---------- http ----------
const json = (res, code, obj, extra = {}) => {
  res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store", ...extra });
  res.end(JSON.stringify(obj));
};
const sessionOf = (req) => {
  const m = /(?:^|;\s*)ac_session=([a-f0-9]{32})/.exec(req.headers.cookie || "");
  return m ? sessions.get(m[1]) : null;
};
// Last X-Forwarded-For entry is the one the platform edge appended; the
// first is client-supplied and spoofable, which would bypass per-IP limits.
const clientIp = (req) => (req.headers["x-forwarded-for"] || req.socket.remoteAddress || "?")
  .toString().split(",").pop().trim();

http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://x");
    if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/app" ||
        /^\/app\/(dashboard|card|history|settings)\/?$/.test(url.pathname))) {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      return res.end(page());
    }
    if (url.pathname === "/healthz") {
      const now = Date.now();
      const inWindow = provisionLog.filter((e) => now - e.at <= HOUR);
      return json(res, 200, { ok: true, sessions: sessions.size, pool: poolState,
        provisionLastHour: inWindow.length,
        provisionIpsLastHour: new Set(inWindow.map((e) => e.ip)).size });
    }
    if (url.pathname === "/api/state" && req.method === "GET") {
      const s = sessionOf(req);
      return json(res, 200, s && s.ready ? await sessionState(s) : EXAMPLE_STATE);
    }
    if (url.pathname === "/api/provision" && req.method === "POST") {
      if (!fee) return json(res, 503, { error: "demo provisioning not configured" });
      const existing = sessionOf(req);
      if (existing && existing.ready) return json(res, 200, { job: "done" });
      // Re-click / refresh while provisioning is in flight: resume the SAME
      // job instead of starting a new one (that made loading appear to
      // restart from step one and burned another rate-limit slot).
      if (existing) {
        const running = jobs.get(existing.id);
        if (running && !running.done) {
          return json(res, 200, { job: existing.id, resumed: true });
        }
      }
      const ip = clientIp(req);
      const limit = rateLimitInfo(ip);
      if (limit.limited) {
        const mins = Math.max(1, Math.ceil(limit.retryAfterSeconds / 60));
        return json(res, 429, {
          error: `Demo accounts are busy right now — please try again in about ${mins} minute${mins === 1 ? "" : "s"}. (A rate limit protects the shared testnet faucet.)`,
          retryAfterSeconds: limit.retryAfterSeconds,
        }, { "Retry-After": String(limit.retryAfterSeconds) });
      }
      const logEntry = { ip, at: Date.now() };
      provisionLog.push(logEntry);
      console.log(`provision start ip=${ip} inWindow=${provisionLog.length}`);
      const id = crypto.randomBytes(16).toString("hex");
      const session = { id, ready: false, requestIds: [], requestMeta: {}, receipts: [], threshold: THRESHOLD_USDC, createdAt: Date.now() };
      sessions.set(id, session);
      const job = { step: "Queued — starting shortly", stepIndex: 0, done: false,
        error: null, startedAt: Date.now(), updatedAt: Date.now() };
      jobs.set(id, job);
      enqueue(() => provision(session, (s, idx) => {
          job.step = s;
          // Monotonic: progress never moves backwards.
          if (typeof idx === "number") job.stepIndex = Math.max(job.stepIndex, idx);
          job.updatedAt = Date.now();
        }))
        .then(() => { job.done = true; job.stepIndex = 5; job.updatedAt = Date.now(); persistSessions(); checkPool();
          console.log(`provision ok ip=${ip} wallet=${session.wallet}`); })
        .catch((e) => {
          console.error(`provision failed ip=${ip}:`, String(e.message || e).slice(0, 200));
          job.done = true; job.error = String(e.message || e).slice(0, 200);
          job.updatedAt = Date.now(); sessions.delete(id);
          // A failed provisioning should not eat the visitor's quota.
          const at = provisionLog.indexOf(logEntry);
          if (at >= 0) provisionLog.splice(at, 1);
        });
      return json(res, 202, { job: id }, {
        "Set-Cookie": `ac_session=${id}; HttpOnly; Path=/; Max-Age=604800; SameSite=Lax`,
      });
    }
    const jobMatch = /^\/api\/provision\/([a-f0-9]{32}|done)$/.exec(url.pathname);
    if (jobMatch && req.method === "GET") {
      if (jobMatch[1] === "done") return json(res, 200, { done: true, step: "Your AgentCard is live", stepIndex: 5 });
      const job = jobs.get(jobMatch[1]);
      return job ? json(res, 200, job) : json(res, 404, { error: "unknown job" });
    }
    if (url.pathname === "/api/logout" && req.method === "POST") {
      const s = sessionOf(req);
      if (s) { sessions.delete(s.id); persistSessions(); }
      return json(res, 200, { ok: true }, {
        "Set-Cookie": "ac_session=; HttpOnly; Path=/; Max-Age=0; SameSite=Lax",
      });
    }
    if (url.pathname === "/api/settings" && req.method === "POST") {
      const s = sessionOf(req);
      if (!s || !s.ready) return json(res, 401, { error: "create your demo account first" });
      let body = "";
      for await (const chunk of req) body += chunk;
      const input = body ? JSON.parse(body) : {};
      const clean = (v, max) => String(v || "").replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, max);
      if (input.displayName !== undefined) {
        const name = clean(input.displayName, 40);
        if (name) s.displayName = name;
      }
      if (input.agentNames && typeof input.agentNames === "object") {
        s.agentNames = s.agentNames || {};
        for (const key of ["research", "shopping", "ops"]) {
          const name = clean(input.agentNames[key], 32);
          if (name) s.agentNames[key] = name;
        }
      }
      persistSessions();
      return json(res, 200, { ok: true, displayName: s.displayName || "Demo User",
        agentNames: s.agentNames || {} });
    }
    if (["/api/pay", "/api/request", "/api/decide", "/api/cap", "/api/threshold"].includes(url.pathname) && req.method === "POST") {
      const s = sessionOf(req);
      if (!s || !s.ready) return json(res, 401, { error: "create your demo account first" });
      let body = "";
      for await (const chunk of req) body += chunk;
      const input = body ? JSON.parse(body) : {};
      const result = await enqueue(() =>
        url.pathname === "/api/pay" ? customPay(s, input.agent, input.amount)
        : url.pathname === "/api/request" ? createRequest(s, input.agent || "ops", input.amount ?? DEMO_REQUEST_USDC)
        : url.pathname === "/api/cap" ? setCap(s, input.agent, input.cap)
        : url.pathname === "/api/threshold" ? setThreshold(s, input.threshold)
        : decide(s, Number(input.id), Boolean(input.approve)));
      persistSessions();
      return json(res, 200, result);
    }
    return json(res, 404, { error: "not found" });
  } catch (e) {
    try { persistSessions(); } catch {}
    return json(res, 500, { error: String(e.message || e).slice(0, 300) });
  }
}).listen(PORT, () => {
  console.log("agentcard dashboard on", PORT);
  loadSessions();
  checkPool();
  setInterval(() => checkPool(), 5 * 60_000).unref();
});
