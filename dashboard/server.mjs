// AgentCard dashboard — live Stellar testnet demo, per-visitor demo accounts.
// Design: approved preview v4. Each visitor gets their OWN smart account
// (own agents/caps/approval queue) provisioned server-side with testnet
// keys held server-side only, persisted encrypted at rest (AES-256-GCM) so a
// Railway restart does not lose a judge's demo account. No shared wallet to
// drain. Testnet only — never put mainnet keys in this store.
import http from "node:http";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  rpc, Horizon, TransactionBuilder, Operation, Keypair, Networks, BASE_FEE,
  Address, Asset, nativeToScVal, xdr, hash, scValToNative, StrKey,
} from "@stellar/stellar-sdk";
import { createAgentApi, ApiError, AGENT_KEYS } from "./agent-api.mjs";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 8080;
const server = new rpc.Server("https://soroban-testnet.stellar.org");
const horizon = new Horizon.Server("https://horizon-testnet.stellar.org");

const USDC_ISSUER = process.env.USDC_ISSUER || "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const USDC_SAC = process.env.USDC_SAC || "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";
const SPENDING_POLICY = process.env.SPENDING_POLICY || "CASYN52FT3YURHLLMGPU53TL2EE3N7GPH47334X6U5YCY6XULSRJBUI3";
const LEGACY_APPROVAL_POLICY = "CCNLC7Y6LJKECTOASCJBDWGZWTPANNUWYWG7QJV64HF7R7I3CDL3QJ2H"; // v2: owner set_threshold
const APPROVAL_POLICY = process.env.APPROVAL_POLICY || LEGACY_APPROVAL_POLICY;
// Per-session approval policy: sessions provisioned before the hardened
// contract was activated keep using the legacy contract their wallet
// context rules point at; new sessions record the env policy at
// provisioning. Switching the env never orphans an existing session.
export function policyOf(session) {
  return session?.approvalPolicy || LEGACY_APPROVAL_POLICY;
}
const VERIFIER = process.env.VERIFIER || "CCRDGPXEMUYMJF23MLDO3L64MPRD3BOMPQSYCQONTZCGZ2HVVLVMR76D";
const MERCHANT = process.env.MERCHANT || "GCF6J4U5BTTQZDAI3KHG775JABJU63L73PWZBIPBXCPHWZFRX4PALI7I";
const WALLET_WASM_HASH = process.env.WALLET_WASM_HASH || "6af003a99160f325f78cc3e6a9db6d5223157da7d503e8f1feca902c39bc5525";
const THRESHOLD_USDC = 25;
const DEMO_REQUEST_USDC = 30;
const FUND_USDC = 80;
const MAX_PENDING_PER_AGENT = 3;
// Approval expiry: a pending request older than this can no longer be
// approved through the dashboard or API; the agent must submit a fresh
// request. Enforced server-side before any approve transaction.
export const APPROVAL_TTL_MS = 24 * 60 * 60 * 1000;
export function approvalExpired(meta, now = Date.now()) {
  return Boolean(meta?.createdAt) && now - meta.createdAt > APPROVAL_TTL_MS;
}
// Recipient allowlist (human-managed, per session): the demo merchant is
// always allowed so the proven demo flow never breaks; any other
// recipient must be added by the human in Settings. Enforcement is
// server-side in this testnet demo — NOT on-chain — and is never claimed
// as contract enforcement. Agents/API keys cannot change the list.
export const MAX_ALLOWLIST = 20;
export function validRecipient(addr) {
  return typeof addr === "string" &&
    (StrKey.isValidEd25519PublicKey(addr) || StrKey.isValidContract(addr));
}
export function allowlistOf(session) {
  return Array.isArray(session?.allowlist) ? session.allowlist : [];
}
export function recipientAllowed(session, recipient) {
  const r = recipient || MERCHANT;
  return r === MERCHANT || allowlistOf(session).includes(r);
}
export function assertRecipientAllowed(session, recipient) {
  const r = recipient || MERCHANT;
  if (!validRecipient(r)) {
    const e = new ApiError(400, "invalid_recipient",
      "recipient must be a valid Stellar testnet account (G…) or contract (C…) address");
    e.definitive = true; throw e;
  }
  if (!recipientAllowed(session, r)) {
    const e = new ApiError(403, "recipient_not_allowlisted",
      "recipient is not on your allowlist — add it in Settings first; nothing was sent");
    e.definitive = true; throw e;
  }
  return r;
}
// Per-agent history export (human session only): receipts already carry
// no secrets; export whitelists fields explicitly so a future receipt
// field can never leak keys/tokens into a downloaded file.
export function historyRows(session, agentKey = null) {
  if (agentKey !== null && !AGENT_KEYS.includes(agentKey)) {
    throw new ApiError(400, "unknown_agent", "unknown agent");
  }
  return (session.receipts || [])
    .filter((r) => agentKey === null || r.agent === agentKey)
    .map((r) => ({
      at: r.at ? new Date(r.at).toISOString() : null,
      agent: r.agent || null,
      agent_name: r.agentName || null,
      kind: r.kind || null,
      title: r.title || null,
      amount_usdc: typeof r.amount === "number" ? r.amount : null,
      recipient: r.recipient || null,
      request_id: r.requestId ?? null,
      tx_hash: r.hash || null,
    }));
}
export function historyCsv(rows) {
  const cols = ["at", "agent", "agent_name", "kind", "title",
    "amount_usdc", "recipient", "request_id", "tx_hash"];
  const esc = (v) => {
    if (v === null || v === undefined) return "";
    let s = String(v);
    // Spreadsheet formula injection guard for text fields.
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  return [cols.join(","), ...rows.map((r) => cols.map((c) => esc(r[c])).join(","))]
    .join("\n") + "\n";
}
const DASHBOARD_WRITES_PER_MINUTE = 30;
const usdcAsset = new Asset("USDC", USDC_ISSUER);

const fee = process.env.FEE_SECRET ? Keypair.fromSecret(process.env.FEE_SECRET) : null;
const simSource = fee ? fee.publicKey() : MERCHANT;
const toUsdc = (s) => Number(BigInt(s)) / 1e7;
const stroops = (usdc) => BigInt(Math.round(usdc * 1e7));

// Env limits fail closed: an invalid value (0, negative, non-numeric)
// falls back to the safe default instead of disabling the limit.
export function envPositiveInt(name, fallback, raw = process.env[name]) {
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) {
    console.warn(`env ${name}=${JSON.stringify(raw)} is not a positive integer; using default ${fallback}`);
    return fallback;
  }
  return n;
}

// ---------- timeouts ----------
// Every network call is bounded. Pre-submit timeouts are definitive
// (nothing was sent); a timeout after send is AMBIGUOUS — the tx may
// have landed — and is flagged as such so callers never blindly retry.
function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const e = new Error(`${label} timed out after ${ms}ms`);
      e.code = "timeout";
      reject(e);
    }, ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}
const RPC_TIMEOUT_MS = 15_000;
const POLL_TIMEOUT_MS = 45_000;

async function fetchFriendbot(address) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 10_000);
  try {
    const res = await fetch(`https://friendbot.stellar.org/?addr=${address}`,
      { signal: ctrl.signal });
    if (!res.ok) throw new Error(`friendbot HTTP ${res.status}`);
    return res;
  } finally { clearTimeout(timer); }
}

// ---------- chain helpers ----------
async function simulate(contract, fn, args) {
  return withTimeout((async () => {
    const acct = await server.getAccount(simSource);
    const tx = new TransactionBuilder(acct, { fee: BASE_FEE, networkPassphrase: Networks.TESTNET })
      .addOperation(Operation.invokeContractFunction({ contract, function: fn, args }))
      .setTimeout(60).build();
    const sim = await server.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) {
      const e = new Error(sim.error.split("\n")[0]);
      e.definitive = true;
      throw e;
    }
    return scValToNative(sim.result.retval);
  })(), RPC_TIMEOUT_MS, "simulate");
}

async function simulateRaw(contract, fn, args) {
  return withTimeout((async () => {
    const acct = await horizon.loadAccount(simSource);
    const tx = new TransactionBuilder(acct, { fee: BASE_FEE, networkPassphrase: Networks.TESTNET })
      .addOperation(Operation.invokeContractFunction({ contract, function: fn, args }))
      .setTimeout(60).build();
    const sim = await server.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) {
      const e = new Error(sim.error.split("\n")[0]);
      e.definitive = true;
      throw e;
    }
    return sim.result.retval;
  })(), RPC_TIMEOUT_MS, "simulate");
}

// Send + poll with honest ambiguity: once sendTransaction is attempted,
// any failure may mean the tx landed. Such errors carry .ambiguous and
// the tx hash; callers must not retry the same payment blindly.
async function sendAndPoll(ready, label) {
  let sent;
  try {
    sent = await withTimeout(server.sendTransaction(ready), RPC_TIMEOUT_MS, "sendTransaction");
  } catch (e) {
    e.ambiguous = true;
    e.txHash = ready.hash().toString("hex");
    throw e;
  }
  let res;
  try {
    res = await withTimeout(server.pollTransaction(sent.hash, { attempts: 30 }),
      POLL_TIMEOUT_MS, "pollTransaction");
  } catch (e) {
    e.ambiguous = true;
    e.txHash = sent.hash;
    e.message = `${label} submitted (${sent.hash}) but confirmation timed out — ` +
      "check the explorer/history before retrying";
    throw e;
  }
  if (res.status !== "SUCCESS") {
    const e = new Error("tx failed " + sent.hash);
    e.txHash = sent.hash;
    throw e;
  }
  return { hash: sent.hash, res };
}

async function submit(op, signer) {
  const account = await withTimeout(server.getAccount(signer.publicKey()), RPC_TIMEOUT_MS, "getAccount");
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: Networks.TESTNET })
    .addOperation(op).setTimeout(120).build();
  const sim = await withTimeout(server.simulateTransaction(tx), RPC_TIMEOUT_MS, "simulate");
  if (rpc.Api.isSimulationError(sim)) {
    const e = new Error("sim: " + sim.error.split("\n")[0]);
    e.definitive = true; // rejected in simulation: nothing was sent
    throw e;
  }
  const ready = rpc.assembleTransaction(tx, sim).build();
  ready.sign(signer);
  const { hash: txHash, res } = await sendAndPoll(ready, "transaction");
  return { hash: txHash, retval: res.returnValue ? scValToNative(res.returnValue) : null, res };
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
  const build = async (o) => new TransactionBuilder(
    await withTimeout(server.getAccount(fee.publicKey()), RPC_TIMEOUT_MS, "getAccount"),
    { fee: BASE_FEE, networkPassphrase: Networks.TESTNET }).addOperation(o).setTimeout(120).build();
  const sim1 = await withTimeout(server.simulateTransaction(await build(op())), RPC_TIMEOUT_MS, "simulate");
  if (rpc.Api.isSimulationError(sim1)) {
    const e = new Error("sim1: " + sim1.error.split("\n")[0]);
    e.definitive = true;
    throw e;
  }
  const entry = sim1.result.auth.find((a) => a.credentials().switch().name === "sorobanCredentialsAddress"
    && Address.fromScAddress(a.credentials().address().address()).toString() === wallet);
  if (!entry) throw new Error("no wallet auth entry");
  const creds = entry.credentials().address();
  creds.signatureExpirationLedger(
    (await withTimeout(server.getLatestLedger(), RPC_TIMEOUT_MS, "getLatestLedger")).sequence + 60);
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
  const sim2 = await withTimeout(server.simulateTransaction(tx), RPC_TIMEOUT_MS, "simulate");
  if (rpc.Api.isSimulationError(sim2)) {
    const e = new Error("rejected by contract: " +
      (sim2.error.match(/Error\([A-Za-z]+, [^)]+\)/g)?.join(" ") ?? sim2.error.split("\n")[0]));
    e.definitive = true; // simulation rejection: nothing was sent
    throw e;
  }
  const ready = rpc.assembleTransaction(tx, sim2).build();
  ready.sign(fee);
  const { hash: txHash, res } = await sendAndPoll(ready, "payment");
  return { hash: txHash, retval: res.returnValue ? scValToNative(res.returnValue) : null };
}

async function devBalances() {
  const a = await withTimeout(horizon.loadAccount(fee.publicKey()), RPC_TIMEOUT_MS, "loadAccount");
  const get = (code) => parseFloat(a.balances.find((b) => (b.asset_code || "XLM") === code)?.balance ?? "0");
  return { usdc: get("USDC"), xlm: get("XLM") };
}

// Testnet faucet route from stage 1: friendbot XLM -> buy USDC on SDEX.
async function ensureDevUsdc(needed) {
  let bal = await devBalances();
  if (bal.usdc >= needed) return;
  if (bal.xlm < 3500) {
    try { await fetchFriendbot(fee.publicKey()); }
    catch (e) { console.warn("friendbot for fee account failed:", String(e.message || e).slice(0, 120)); }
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
        const acct = await withTimeout(horizon.loadAccount(fee.publicKey()), RPC_TIMEOUT_MS, "loadAccount");
        const tx = new TransactionBuilder(acct, { fee: BASE_FEE, networkPassphrase: Networks.TESTNET })
          .addOperation(Operation.pathPaymentStrictReceive({
            sendAsset: Asset.native(), sendMax: String(buy * 30),
            destination: fee.publicKey(), destAsset: usdcAsset, destAmount: String(buy), path: [],
          })).setTimeout(120).build();
        tx.sign(fee);
        await withTimeout(horizon.submitTransaction(tx), POLL_TIMEOUT_MS, "horizon submit");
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
const POOL_LOW_USDC = envPositiveInt("POOL_LOW_USDC", 400);
const POOL_TARGET_USDC = envPositiveInt("POOL_TARGET_USDC", 800);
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
// No hardcoded fallback key: on Railway/production one of those env vars is
// REQUIRED (fail start otherwise); locally a random per-process key is used
// with a loud warning (sessions then do not survive a restart — honestly).
// Store path: SESSION_STORE_PATH — point it at a Railway volume mount in
// production; default is ./data next to the server. Testnet demo keys only.
let SESSION_STORE_PATH = process.env.SESSION_STORE_PATH || path.join(DIR, "data", "sessions.enc.json");
const SESSION_TTL_MS = 7 * 24 * 3600_000;
const sessionKey = (() => {
  const material = process.env.SESSION_ENCRYPTION_KEY || process.env.FEE_SECRET;
  if (material) return crypto.createHash("sha256").update(material).digest();
  if (process.env.RAILWAY_ENVIRONMENT || process.env.NODE_ENV === "production") {
    throw new Error("SESSION_ENCRYPTION_KEY (or FEE_SECRET) must be set in production — refusing to start with an ephemeral session key");
  }
  console.warn("WARNING: SESSION_ENCRYPTION_KEY/FEE_SECRET not set — using a random per-process session key; demo sessions will NOT survive a restart");
  return crypto.randomBytes(32);
})();
function serializeSession(s) {
  return { id: s.id, ready: s.ready, wallet: s.wallet, deployTx: s.deployTx, fundTx: s.fundTx,
    threshold: s.threshold, thresholdByAgent: s.thresholdByAgent || null,
    createdAt: s.createdAt, displayName: s.displayName,
    agentNames: s.agentNames, requestIds: s.requestIds, requestMeta: s.requestMeta,
    receipts: s.receipts, ownerSecret: s.owner.secret(),
    // API key hashes only (never the keys) + idempotency records, inside
    // the same encrypted session store; logout deletes the whole session.
    apiKeys: s.apiKeys || {}, idempotency: s.idempotency || {}, allowlist: allowlistOf(s),
    recipientLimits: s.recipientLimits || {}, schedules: s.schedules || [],
    ownerIdentity: s.ownerIdentity || null, approvalPolicy: s.approvalPolicy || null,
    agents: Object.fromEntries(Object.entries(s.agents).map(([k, a]) =>
      [k, { name: a.name, rule: a.rule, cap: a.cap, secret: a.kp.secret() }])) };
}
// Returns true on success, false on failure (never throws, never silent).
// Callers that promise deletion/issuance MUST check the result; callers
// reporting an already-submitted on-chain payment log + warn instead.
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
    return true;
  } catch (e) {
    console.error("session persist FAILED:", String(e.message || e).slice(0, 200));
    return false;
  }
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
      session.apiKeys = session.apiKeys || {};
      session.idempotency = session.idempotency || {};
      session.allowlist = Array.isArray(session.allowlist) ? session.allowlist.filter(validRecipient) : [];
      session.recipientLimits = (session.recipientLimits && typeof session.recipientLimits === "object" && !Array.isArray(session.recipientLimits))
        ? Object.fromEntries(Object.entries(session.recipientLimits)
            .filter(([addr, v]) => validRecipient(addr) && typeof v === "number" && v > 0))
        : {};
      session.schedules = Array.isArray(session.schedules)
        ? session.schedules.filter((x) => x && typeof x.id === "string" &&
            AGENT_KEYS.includes(x.agent) && typeof x.amount === "number" &&
            validRecipient(x.recipient) && Number.isInteger(x.intervalHours) &&
            typeof x.nextRunAt === "number")
        : [];
      if (!session.thresholdByAgent) delete session.thresholdByAgent;
      sessions.set(session.id, session); restored++;
    }
    if (restored) console.log(`restored ${restored} demo session(s) from encrypted store`);
  } catch (e) {
    if (e.code === "ENOENT") return;
    // Corrupt/unreadable store: preserve the evidence, shout, start fresh.
    // Never silently discard a judge's account file.
    const backup = SESSION_STORE_PATH + ".corrupt-" + Date.now();
    try { fs.copyFileSync(SESSION_STORE_PATH, backup); } catch {}
    console.error(`session store corrupt/unreadable (${String(e.message || e).slice(0, 200)}); backed up to ${backup}; starting fresh`);
  }
}
// Provisioning jobs are keyed by a SEPARATE random job token, never the
// session id: the polling URL carries no credential, and a job token
// cannot be used as a session cookie. On completion the session id is
// rotated (see polling handler), so the pre-provisioning cookie dies.
const jobs = new Map(); // jobToken -> {step, stepIndex, done, error, sessionId, ip, rotated, startedAt, updatedAt}
const activeProvisionByIp = new Map(); // ip -> jobToken (one at a time per IP)
const provisionLog = []; // {ip, at}
const HOUR = 3600_000;
// Judging-friendly limits: shared testing / venue NAT exhausted the old
// 3-per-IP + 30-global caps. Per-IP still stops abuse; the global cap is
// what protects the testnet USDC pool (provisioning is serialized anyway).
const PROVISION_PER_IP_PER_HOUR = envPositiveInt("PROVISION_PER_IP_PER_HOUR", 10);
const PROVISION_GLOBAL_PER_HOUR = envPositiveInt("PROVISION_GLOBAL_PER_HOUR", 60);

function rateLimitInfo(ip) {
  const now = Date.now();
  while (provisionLog.length && now - provisionLog[0].at > HOUR) provisionLog.shift();
  const mine = provisionLog.filter((e) => e.ip === ip);
  let retryAfterSeconds = 0;
  if (mine.length >= PROVISION_PER_IP_PER_HOUR) {
    retryAfterSeconds = Math.max(retryAfterSeconds,
      Math.ceil((mine[0].at + HOUR - now) / 1000));
  }
  if (provisionLog.length >= PROVISION_GLOBAL_PER_HOUR) {
    retryAfterSeconds = Math.max(retryAfterSeconds,
      Math.ceil((provisionLog[0].at + HOUR - now) / 1000));
  }
  return { limited: retryAfterSeconds > 0, retryAfterSeconds };
}

// Dashboard write rate limit: 30/minute/session on every mutating
// dashboard endpoint, so a script with a session cookie cannot spam
// on-chain writes through the shared fee account.
const writeHits = new Map(); // sessionId -> [timestamps]
function dashboardWriteRetry(sessionId, nowMs = Date.now()) {
  const list = (writeHits.get(sessionId) || []).filter((at) => nowMs - at < 60_000);
  if (list.length >= DASHBOARD_WRITES_PER_MINUTE) {
    writeHits.set(sessionId, list);
    return Math.max(1, Math.ceil((list[0] + 60_000 - nowMs) / 1000));
  }
  list.push(nowMs);
  writeHits.set(sessionId, list);
  return 0;
}

// One serialized write chain (the fee account nonce demands it), but
// bounded: at most QUEUE.max waiting+running, and a job that has not
// STARTED within QUEUE.waitMs is abandoned with 503 instead of piling
// up behind a stuck chain. A job already running is never interrupted.
const QUEUE = { max: 50, waitMs: 120_000 };
let writeChain = Promise.resolve();
let queueDepth = 0;
function enqueue(fn) {
  if (queueDepth >= QUEUE.max) {
    return Promise.reject(new ApiError(503, "queue_full",
      "the demo is busy right now — please retry in a moment"));
  }
  queueDepth++;
  let started = false, abandoned = false;
  const run = writeChain.then(async () => {
    if (abandoned) return undefined;
    started = true;
    return fn();
  });
  writeChain = run.catch(() => {});
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (!started) {
        abandoned = true;
        reject(new ApiError(503, "queue_timeout",
          "the demo queue is backed up — nothing was submitted; please retry"));
      }
    }, QUEUE.waitMs);
    run.then(
      (v) => { clearTimeout(timer); queueDepth--; if (!abandoned) resolve(v); },
      (e) => { clearTimeout(timer); queueDepth--; if (!abandoned) reject(e); });
  });
}

// Logout/revoke vs queued work: revalidate that this exact session is
// still registered (and ready) immediately before each on-chain submit.
// Work still queued/pre-submit is cancelled; a transaction already sent
// on-chain cannot be cancelled and will complete — receipts record it.
// Owner-session proof (local strengthening, honest scope): before any
// owner-managed action, verify this session is live AND the server still
// holds a working owner keypair for it by signing+verifying a fresh
// challenge locally. This proves key possession server-side; it does NOT
// prove a human identity — the dashboard session cookie is the bearer
// credential in this testnet demo, and the owner key is server-held.
// The hardened approval contract (owner.require_auth on request/approve/
// reject) is local-only until redeployed; see docs/OWNER-AUTH.md.
export function assertOwnerSession(session) {
  assertSessionLive(session);
  const owner = session.owner;
  if (!owner || typeof owner.sign !== "function" ||
      typeof owner.verify !== "function" || !session.wallet) {
    throw new ApiError(401, "owner_session_invalid",
      "owner session is incomplete — create a fresh demo account");
  }
  const challenge = crypto.randomBytes(32);
  let ok = false;
  try { ok = owner.verify(challenge, owner.sign(challenge)); } catch { ok = false; }
  if (!ok) {
    throw new ApiError(401, "owner_session_invalid",
      "owner key check failed — create a fresh demo account");
  }
  return owner.publicKey();
}

// Owner key-control proof (no KYC, no personal data): the human signs a
// short-lived, single-use challenge with a Stellar keypair THEY hold
// (outside this server) and pastes back only the public key + signature —
// never a secret. Verifying it proves control of that key at that moment.
// It does NOT prove legal/human identity; anyone holding the key passes.
// Challenges live in memory only and expire in 5 minutes.
export const OWNER_CHALLENGE_TTL_MS = 5 * 60_000;
export function createOwnerChallenge(session, now = Date.now()) {
  const id = crypto.randomBytes(16).toString("hex");
  const nonce = crypto.randomBytes(16).toString("hex");
  const sessionTag = crypto.createHash("sha256").update(session.id).digest("hex").slice(0, 16);
  const expiresAt = now + OWNER_CHALLENGE_TTL_MS;
  const message = [
    "AgentCard owner key-control challenge (Stellar testnet demo)",
    `session:${sessionTag}`,
    `nonce:${nonce}`,
    `expires:${new Date(expiresAt).toISOString()}`,
    "Signing this proves control of your key only — no identity, no funds move.",
  ].join("\n");
  session._ownerChallenges = session._ownerChallenges || new Map();
  // Bound memory: drop expired challenges on each new one.
  for (const [k, v] of session._ownerChallenges) {
    if (v.expiresAt < now) session._ownerChallenges.delete(k);
  }
  session._ownerChallenges.set(id, { message, expiresAt, used: false });
  return { challenge_id: id, message, expires_at: expiresAt };
}
export function verifyOwnerChallenge(session, challengeId, publicKey, signature, now = Date.now()) {
  const rec = session._ownerChallenges?.get(challengeId);
  if (!rec || rec.used) {
    throw new ApiError(400, "challenge_invalid", "challenge unknown or already used — request a new one");
  }
  if (rec.expiresAt < now) {
    session._ownerChallenges.delete(challengeId);
    throw new ApiError(400, "challenge_expired", "challenge expired — request a new one");
  }
  if (!validRecipient(publicKey) || !String(publicKey).startsWith("G")) {
    throw new ApiError(400, "invalid_public_key", "public_key must be a Stellar account address (G…)");
  }
  let sig;
  try {
    sig = Buffer.from(String(signature || ""), "base64");
    if (sig.length !== 64) sig = Buffer.from(String(signature || ""), "hex");
  } catch { sig = Buffer.alloc(0); }
  let ok = false;
  try {
    ok = sig.length === 64 &&
      Keypair.fromPublicKey(publicKey).verify(Buffer.from(rec.message, "utf8"), sig);
  } catch { ok = false; }
  if (!ok) {
    throw new ApiError(400, "signature_invalid",
      "signature does not verify for that public key and challenge message");
  }
  rec.used = true;
  session._ownerChallenges.delete(challengeId);
  session.ownerIdentity = {
    publicKey, provenAt: now, method: "stellar-key-signature",
    keyControlProven: true, humanIdentityProven: false,
  };
  return session.ownerIdentity;
}

function assertSessionLive(session) {
  if (sessions.get(session.id) !== session || !session.ready) {
    throw new ApiError(401, "session_gone",
      "session ended before this operation was submitted — nothing was sent");
  }
}

// Periodic cleanup: expired sessions (7d), finished/old jobs, stale
// rate-limit buckets. Session expiry is also enforced in sessionOf().
function sweep(nowMs = Date.now()) {
  for (const [id, s] of sessions) {
    if (nowMs - (s.createdAt || 0) > SESSION_TTL_MS) sessions.delete(id);
  }
  for (const [token, job] of jobs) {
    if ((job.done && nowMs - job.updatedAt > HOUR) ||
        nowMs - job.startedAt > 2 * HOUR) {
      jobs.delete(token);
      if (activeProvisionByIp.get(job.ip) === token) activeProvisionByIp.delete(job.ip);
    }
  }
  for (const [id, list] of writeHits) {
    if (!list.length || nowMs - list[list.length - 1] >= 60_000) writeHits.delete(id);
  }
  while (provisionLog.length && nowMs - provisionLog[0].at > HOUR) provisionLog.shift();
}

async function provision(session, step) {
  const alive = () => sessions.get(session.id) === session;
  step("Creating your demo keys", 0);
  session.owner = Keypair.random();
  session.agents = {
    ops: { name: "Ops Agent", kp: Keypair.random(), rule: 1, cap: 50 },
    research: { name: "Research Agent", kp: Keypair.random(), rule: 2, cap: 30 },
    shopping: { name: "Shopping Agent", kp: Keypair.random(), rule: 3, cap: 10 },
  };
  step("Funding your owner wallet from the testnet faucet", 1);
  try {
    await fetchFriendbot(session.owner.publicKey());
  } catch (e) {
    // Friendbot down/rate-limited: fund the owner with XLM from the fee
    // account instead of failing the whole provisioning.
    console.warn("friendbot for new owner failed, funding XLM from fee account:",
      String(e.message || e).slice(0, 120));
    await submit(Operation.payment({
      destination: session.owner.publicKey(), asset: Asset.native(), amount: "5",
    }), fee);
  }
  await ensureDevUsdc(FUND_USDC + 20);
  if (!alive()) throw new Error("session ended during provisioning");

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
  session.approvalPolicy = APPROVAL_POLICY;
  session.deployTx = create.hash;
  session._orphan = { wallet: session.wallet, owner: session.owner.publicKey(), fundedUsdc: 0 };

  for (const key of ["research", "shopping"]) {
    const a = session.agents[key];
    step(`Setting ${a.name} cap (${a.cap} USDC)`, 3);
    const latest = (await withTimeout(server.getLatestLedger(), RPC_TIMEOUT_MS, "getLatestLedger")).sequence;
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

  if (!alive()) throw new Error("session ended during provisioning");
  step(`Funding your treasury with ${FUND_USDC} testnet USDC`, 4);
  const fund = await submit(Operation.invokeContractFunction({
    contract: USDC_SAC, function: "transfer",
    args: [new Address(fee.publicKey()).toScVal(), new Address(session.wallet).toScVal(),
      nativeToScVal(stroops(FUND_USDC), { type: "i128" })],
  }), fee);
  session.fundTx = fund.hash;
  if (session._orphan) session._orphan.fundedUsdc = FUND_USDC;
  session.receipts.push(
    { title: "Your smart account was created", hash: session.deployTx, kind: "deploy", at: Date.now() },
    { title: "Treasury funded with demo USDC", amount: FUND_USDC, hash: fund.hash, kind: "fund", at: Date.now() });
  session.ready = true;
  delete session._orphan;
  step("Your AgentCard is live", 5);
}

// Best-effort cleanup after a partial provisioning failure: structured
// orphan log, and if the treasury was already funded, try to return the
// USDC to the fee account so the pool is not silently drained.
async function cleanupOrphan(session, ip) {
  const orphan = session._orphan;
  if (!orphan) return;
  console.error(`provision orphan ip=${ip} wallet=${orphan.wallet} owner=${orphan.owner} fundedUsdc=${orphan.fundedUsdc}`);
  if (orphan.fundedUsdc > 0 && session.owner) {
    try {
      await walletInvoke(session.wallet, USDC_SAC, "transfer", [
        new Address(session.wallet).toScVal(), new Address(fee.publicKey()).toScVal(),
        nativeToScVal(stroops(orphan.fundedUsdc), { type: "i128" }),
      ], 0, session.owner);
      console.error(`provision orphan USDC returned to fee account wallet=${orphan.wallet}`);
    } catch (e) {
      console.error(`provision orphan USDC return FAILED wallet=${orphan.wallet}:`,
        String(e.message || e).slice(0, 200));
    }
  }
}

async function spending(wallet, rule) {
  const d = await simulate(SPENDING_POLICY, "get_spending_limit_data",
    [nativeToScVal(rule, { type: "u32" }), new Address(wallet).toScVal()]);
  return { used: toUsdc(d.cached_total_spent), cap: toUsdc(d.spending_limit) };
}

const agentName = (session, key, fallback) =>
  (session.agentNames && session.agentNames[key]) || fallback;

// Per-agent threshold when a setThreshold partially failed and rollback
// could not restore uniformity; otherwise the single session threshold.
export function thresholdFor(session, key) {
  return session.thresholdByAgent?.[key] ?? session.threshold ?? THRESHOLD_USDC;
}

async function sessionState(session) {
  // Resilient: one failed simulate must not blank the dashboard. Failed
  // parts fall back to the last known values (marked stale + warnings);
  // with no cache they are null rather than fabricated.
  const warnings = [];
  const last = session._lastState || null;
  const [balR, researchR, shoppingR, opsR] = await Promise.allSettled([
    simulate(USDC_SAC, "balance", [new Address(session.wallet).toScVal()]),
    spending(session.wallet, 2), spending(session.wallet, 3), spending(session.wallet, 1),
  ]);
  const pick = (r, cached, label) => {
    if (r.status === "fulfilled") return { value: r.value, stale: false };
    warnings.push(`${label} unavailable — showing last known value`);
    return { value: cached ?? null, stale: true };
  };
  const lastAgent = (key) => last?.agents?.find((a) => a.key === key);
  const bal = pick(balR, last?.treasury?.total != null ? stroops(last.treasury.total) : null, "treasury balance");
  const research = pick(researchR, lastAgent("research"), "Research Agent spending");
  const shopping = pick(shoppingR, lastAgent("shopping"), "Shopping Agent spending");
  const ops = pick(opsR, lastAgent("ops"), "Ops Agent spending");

  const reqResults = await Promise.allSettled(session.requestIds.map((id) =>
    simulate(policyOf(session), "get_request", [nativeToScVal(BigInt(id), { type: "u64" })])));
  const requests = session.requestIds.map((id, i) => {
    const meta = (session.requestMeta || {})[id] || { agent: "ops" };
    const name = agentName(session, meta.agent,
      (session.agents[meta.agent] || {}).name || "Agent");
    const r = reqResults[i];
    if (r.status === "fulfilled") {
      const status = Number(r.value.status);
      const expired = (status === 0 || status === 1) && approvalExpired(meta);
      return { id, amount: toUsdc(r.value.amount), status, agent: meta.agent,
        agentName: name, expired, recipient: meta.recipient || MERCHANT,
        expiresAt: meta.createdAt ? meta.createdAt + APPROVAL_TTL_MS : null,
        canApprove: (status === 0 || status === 1) && !expired, canReject: status === 0 };
    }
    warnings.push(`request #${id} status unavailable — showing last known value`);
    const cached = last?.requests?.find((x) => x.id === id);
    if (cached) return { ...cached, agentName: name, stale: true };
    return { id, amount: meta.amount ?? null, status: null, agent: meta.agent,
      agentName: name, canApprove: false, canReject: false, stale: true };
  });

  let threshold = session.threshold ?? THRESHOLD_USDC;
  try {
    const cfg = await simulate(policyOf(session), "get_config",
      [new Address(session.wallet).toScVal(), nativeToScVal(1, { type: "u32" })]);
    // Only sync the uniform value when no per-agent divergence is known.
    if (!session.thresholdByAgent) {
      threshold = toUsdc(cfg.threshold);
      session.threshold = threshold;
    }
  } catch { warnings.push("approval threshold unavailable — showing last known value"); }

  const agentView = (key, fallbackName, picked) => ({
    key, name: agentName(session, key, fallbackName),
    used: picked.value?.used ?? null, cap: picked.value?.cap ?? null,
    ...(picked.stale ? { stale: true } : {}),
  });
  const state = {
    mode: "live", network: "Stellar testnet", threshold, merchant: MERCHANT,
    thresholds: Object.fromEntries(AGENT_KEYS.map((k) => [k, thresholdFor(session, k)])),
    wallet: session.wallet, owner: session.owner.publicKey(),
    displayName: session.displayName || "Demo User",
    deployTx: session.deployTx || null, fundTx: session.fundTx || null,
    createdAt: session.createdAt,
    treasury: { total: bal.value != null ? toUsdc(bal.value) : null,
      ...(bal.stale ? { stale: true } : {}) },
    agents: [
      agentView("research", "Research Agent", research),
      agentView("shopping", "Shopping Agent", shopping),
      agentView("ops", "Ops Agent", ops),
    ],
    // Status 1 = approved but not yet executed (payment failed after the
    // approve tx). Keep it in the queue so the user can tap Approve again
    // to execute it instead of it vanishing while still unpaid.
    // canReject is false for status 1: an approved request cannot be
    // rejected, only executed.
    requests, pending: requests.filter((r) => r.status === 0 || r.status === 1),
    apiKeys: agentApi.apiKeyMetadata(session),
    ownerAuth: { mode: "server-held testnet owner key + session cookie", humanIdentityProven: false, hardenedContractLive: false },
    ownerIdentity: session.ownerIdentity || null,
    allowlist: allowlistOf(session), recipientLimits: session.recipientLimits || {},
    schedules: session.schedules || [], allowlistEnforcement: "server-side testnet demo (not on-chain)",
    receipts: session.receipts.slice().reverse(),
    warnings,
    fetchedAt: new Date().toISOString(),
  };
  session._lastState = state;
  return state;
}

const EXAMPLE_STATE = {
  mode: "example", network: "Stellar testnet", threshold: THRESHOLD_USDC, merchant: MERCHANT,
  thresholds: { research: THRESHOLD_USDC, shopping: THRESHOLD_USDC, ops: THRESHOLD_USDC },
  treasury: { total: 77 },
  agents: [
    { key: "research", name: "Research Agent", used: 25, cap: 30 },
    { key: "shopping", name: "Shopping Agent", used: 8, cap: 10 },
    { key: "ops", name: "Ops Agent", used: 40, cap: 50 },
  ],
  requests: [], pending: [], receipts: [], warnings: [],
  apiKeys: { research: { exists: false }, shopping: { exists: false }, ops: { exists: false } },
  allowlist: [], recipientLimits: {}, schedules: [], allowlistEnforcement: "server-side testnet demo (not on-chain)",
};

// ---------- actions ----------
// Strict validation: numbers must be JSON numbers (the UI sends numbers),
// at most 2 decimal places — 25.004 is rejected, never silently rounded.
export function parseAmount(value, label = "amount", min = 0.01, max = 1000) {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new ApiError(400, "invalid_amount", `${label} must be a number`);
  }
  if (Math.abs(value * 100 - Math.round(value * 100)) > 1e-9) {
    throw new ApiError(400, "invalid_amount", `${label} must have at most 2 decimal places`);
  }
  if (value < min || value > max) {
    throw new ApiError(400, "invalid_amount", `${label} must be between ${min} and ${max} USDC`);
  }
  return Math.round(value * 100) / 100;
}

export function requireAgent(session, key) {
  if (!AGENT_KEYS.includes(key) || !session.agents?.[key]) {
    throw new ApiError(400, "unknown_agent", "unknown agent");
  }
  return session.agents[key];
}

function recordBlocked(session, key, amt, extra = {}) {
  const name = agentName(session, key, session.agents[key]?.name || "Agent");
  session.receipts.push({ title: `Blocked: ${name} tried to pay ${amt} USDC`,
    amount: amt, hash: null, kind: "blocked", at: Date.now(),
    agent: key, agentName: name, ...extra });
}

async function agentPay(session, key, amount, requestId = null, recipient = MERCHANT) {
  const a = requireAgent(session, key);
  const amt = parseAmount(amount);
  const name = agentName(session, key, a.name);
  const to = assertRecipientAllowed(session, recipient);
  assertRecipientLimit(session, to, amt, requestId);
  assertSessionLive(session);
  let r;
  try {
    r = await walletInvoke(session.wallet, USDC_SAC, "transfer", [
      new Address(session.wallet).toScVal(), new Address(to).toScVal(),
      nativeToScVal(stroops(amt), { type: "i128" }),
    ], a.rule, a.kp);
  } catch (e) {
    if (/Error\(Contract, #13\)/.test(e.message)) {
      // SAC transfer to an account without a USDC trustline.
      recordBlocked(session, key, amt, requestId ? { requestId } : {});
      const err = new ApiError(422, "recipient_cannot_receive",
        "recipient cannot receive USDC yet (no USDC trustline on that account) — nothing was sent");
      err.definitive = true;
      throw err;
    }
    if (/rejected by contract/.test(e.message)) {
      recordBlocked(session, key, amt, requestId ? { requestId } : {});
      const err = new ApiError(422, "rejected_by_contract", e.message);
      err.definitive = true;
      throw err;
    }
    throw e;
  }
  session.receipts.push({ title: `${name} paid`, amount: amt, hash: r.hash, kind: "paid", at: Date.now(), agent: key, agentName: name, recipient: to, ...(requestId ? { requestId } : {}) });
  return { hash: r.hash, amount: amt, agent: name, recipient: to };
}

async function checkPayable(session, key, amt) {
  const a = requireAgent(session, key);
  const [sp, bal] = await Promise.all([
    spending(session.wallet, a.rule),
    simulate(USDC_SAC, "balance", [new Address(session.wallet).toScVal()]),
  ]);
  const remaining = Math.max(sp.cap - sp.used, 0);
  if (amt > sp.cap - sp.used + 1e-9) {
    const e = new ApiError(422, "cap_or_balance",
      `${agentName(session, key, a.name)} has ${remaining.toFixed(2)} USDC of cap left — raise the cap or lower the amount`);
    e.definitive = true;
    throw e;
  }
  if (amt > toUsdc(bal) + 1e-9) {
    const e = new ApiError(422, "cap_or_balance", "treasury balance is too low for that payment");
    e.definitive = true;
    throw e;
  }
  return { ...sp, remaining, balance: toUsdc(bal) };
}

// Pending-approval reserve: at most MAX_PENDING_PER_AGENT pending
// requests per agent, and their total may not exceed the agent's
// remaining cap — otherwise the queue fills with requests that can
// never all be paid (spam / cap exhaustion by queueing).
export function pendingDecision(pending, amt, remaining) {
  if (pending.length >= MAX_PENDING_PER_AGENT) {
    return new ApiError(422, "pending_limit",
      `this agent already has ${pending.length} pending approval requests (max ${MAX_PENDING_PER_AGENT}) — approve or reject one first`);
  }
  const reserved = pending.reduce((sum, p) => sum + p.amount, 0);
  if (reserved + amt > remaining + 1e-9) {
    return new ApiError(422, "pending_reserve",
      `pending requests already reserve ${reserved.toFixed(2)} USDC of this agent's ${remaining.toFixed(2)} USDC remaining cap — approve or reject one first`);
  }
  return null;
}

async function pendingForAgent(session, key) {
  const ids = session.requestIds.filter((id) =>
    ((session.requestMeta || {})[id]?.agent || "ops") === key);
  const results = await Promise.allSettled(ids.map((id) =>
    simulate(policyOf(session), "get_request", [nativeToScVal(BigInt(id), { type: "u64" })])));
  const pending = [];
  for (let i = 0; i < ids.length; i++) {
    if (results[i].status !== "fulfilled") {
      // Fail closed: without knowing the pending set we cannot enforce
      // the reserve, so no new above-threshold request is created.
      const e = new ApiError(503, "pending_check_failed",
        "could not verify this agent's pending requests — please retry in a moment");
      e.definitive = true;
      throw e;
    }
    const status = Number(results[i].value.status);
    if (status === 0 || status === 1) {
      pending.push({ id: ids[i], amount: toUsdc(results[i].value.amount), status });
    }
  }
  return pending;
}

async function createRequest(session, key = "ops", amount = DEMO_REQUEST_USDC, recipient = MERCHANT) {
  const a = requireAgent(session, key);
  const amt = parseAmount(amount);
  const to = assertRecipientAllowed(session, recipient);
  assertRecipientLimit(session, to, amt);
  const threshold = thresholdFor(session, key);
  if (amt <= threshold) {
    const e = new ApiError(422, "below_threshold",
      `amount must be above your ${threshold} USDC approval threshold`);
    e.definitive = true;
    throw e;
  }
  let payable;
  try {
    payable = await checkPayable(session, key, amt);
  } catch (e) {
    // Dashboard/API history: a cap-blocked attempt is recorded so the
    // Blocked filter works. (The API layer's own pre-check records its
    // blocked receipt and throws before reaching here, so no double.)
    if (e.code === "cap_or_balance") recordBlocked(session, key, amt);
    throw e;
  }
  const pending = await pendingForAgent(session, key);
  const denial = pendingDecision(pending, amt, payable.remaining);
  if (denial) { denial.definitive = true; throw denial; }
  assertSessionLive(session);
  // Signed by the pool owner (not the fee account): the hardened approval
  // contract requires owner.require_auth() on request_payment, and the
  // older live contract accepts an owner-signed call just the same.
  const r = await submit(Operation.invokeContractFunction({
    contract: policyOf(session), function: "request_payment",
    args: [new Address(session.wallet).toScVal(), nativeToScVal(a.rule, { type: "u32" }),
      new Address(to).toScVal(),
      nativeToScVal(stroops(amt), { type: "i128" })],
  }), session.owner);
  const id = Number(r.retval);
  session.requestIds.push(id);
  session.requestMeta = session.requestMeta || {};
  session.requestMeta[id] = { agent: key, amount: amt, createdAt: Date.now(), recipient: to };
  const name = agentName(session, key, a.name);
  session.receipts.push({ title: `${name} requested approval (#${id})`,
    amount: amt, hash: r.hash, kind: "request", at: Date.now(), requestId: id, agent: key, agentName: name, recipient: to });
  return { id, hash: r.hash, amount: amt, agent: name, routed: "approval", recipient: to };
}

// Per-recipient limits (human-managed, per session): an extra cap per
// allowlisted address so one recipient cannot drain the pool. Counted
// server-side from paid receipts + still-open approval requests to that
// recipient. Enforcement is server-side in this testnet demo — NOT
// on-chain — and agents/API keys cannot change limits.
export function recipientLimitOf(session, recipient) {
  const v = session?.recipientLimits?.[recipient];
  return typeof v === "number" ? v : null;
}
export function recipientSpent(session, recipient) {
  return (session.receipts || [])
    .filter((r) => r.kind === "paid" && (r.recipient || MERCHANT) === recipient)
    .reduce((sum, r) => sum + (r.amount || 0), 0);
}
export function recipientCommitted(session, recipient, excludeRequestId = null) {
  const receipts = session.receipts || [];
  const closed = new Set(receipts
    .filter((r) => (r.kind === "paid" || r.kind === "rejected") && r.requestId != null)
    .map((r) => r.requestId));
  const pending = receipts
    .filter((r) => r.kind === "request" && r.requestId != null &&
      r.requestId !== excludeRequestId && !closed.has(r.requestId) &&
      (r.recipient || MERCHANT) === recipient)
    .reduce((sum, r) => sum + (r.amount || 0), 0);
  return recipientSpent(session, recipient) + pending;
}
function recipientLimitReasons(session, recipient, amt, excludeRequestId = null) {
  const limit = recipientLimitOf(session, recipient);
  if (limit === null) return [];
  const committed = recipientCommitted(session, recipient, excludeRequestId);
  return committed + amt > limit + 1e-9
    ? [`amount exceeds per-recipient limit (${committed.toFixed(2)} of ${limit.toFixed(2)} USDC already paid or pending to this recipient)`]
    : [];
}
export function assertRecipientLimit(session, recipient, amt, excludeRequestId = null) {
  const reasons = recipientLimitReasons(session, recipient, amt, excludeRequestId);
  if (reasons.length) {
    const e = new ApiError(403, "recipient_limit_exceeded",
      reasons[0] + " — nothing was sent");
    e.definitive = true; throw e;
  }
}

// Pre-payment simulation (read-only): same checks a real payment would
// face — recipient allowlist, agent cap, treasury, approval threshold,
// pending reserve — without creating a transaction, receipt, or any
// state change. Pure decision core is unit-testable without the chain.
export function simulationDecision({ amt, threshold, cap, used, balance,
  recipientValid, recipientAllowed, pendingDenial = null, extraReasons = [] }) {
  const remaining = Math.max(cap - used, 0);
  const reasons = [...extraReasons];
  if (!recipientValid) reasons.push("recipient is not a valid Stellar testnet address");
  else if (!recipientAllowed) {
    reasons.push("recipient is not on the human-managed allowlist");
  }
  if (amt > remaining + 1e-9) {
    reasons.push(`amount exceeds remaining agent cap (${remaining.toFixed(2)} USDC left)`);
  }
  if (amt > balance + 1e-9) reasons.push("amount exceeds treasury balance");
  if (pendingDenial) reasons.push(pendingDenial);
  const ok = reasons.length === 0;
  return { ok, route: !ok ? "rejected" : amt > threshold ? "approval" : "automatic",
    reasons, remaining };
}

async function simulatePayment(session, key, amount, recipient = MERCHANT) {
  const a = requireAgent(session, key);
  const amt = parseAmount(amount);
  const to = recipient || MERCHANT;
  const valid = validRecipient(to);
  const allowed = valid && recipientAllowed(session, to);
  let sp, bal;
  try {
    [sp, bal] = await Promise.all([
      spending(session.wallet, a.rule),
      simulate(USDC_SAC, "balance", [new Address(session.wallet).toScVal()]),
    ]);
  } catch (e) {
    throw new ApiError(503, "simulation_unavailable",
      "could not read cap/balance from testnet — simulation unavailable, nothing was sent");
  }
  const threshold = thresholdFor(session, key);
  let pendingDenial = null;
  if (amt > threshold) {
    try {
      const pending = await pendingForAgent(session, key);
      const denial = pendingDecision(pending, amt, Math.max(sp.cap - sp.used, 0));
      if (denial) pendingDenial = denial.message;
    } catch {
      pendingDenial = "could not verify pending approval requests";
    }
  }
  const extra = recipientLimitReasons(session, to, amt);
  let recipientCanReceive = null;
  if (valid && allowed) {
    try {
      await simulate(USDC_SAC, "balance", [new Address(to).toScVal()]);
      recipientCanReceive = true;
    } catch {
      recipientCanReceive = false;
      extra.push("recipient cannot receive USDC yet (no USDC trustline on that account)");
    }
  }
  const d = simulationDecision({ amt, threshold, cap: sp.cap, used: sp.used,
    balance: toUsdc(bal), recipientValid: valid, recipientAllowed: allowed,
    pendingDenial, extraReasons: extra });
  const round2 = (n) => Math.round(n * 100) / 100;
  return {
    simulated: true, transaction_created: false, state_changed: false,
    ok: d.ok, route: d.route, reasons: d.reasons,
    agent: key, agent_name: agentName(session, key, a.name), amount: amt,
    recipient: to, recipient_valid: valid, recipient_allowed: allowed,
    recipient_kind: to === MERCHANT ? "demo_merchant" : "allowlisted",
    cap: round2(sp.cap), used: round2(sp.used),
    remaining_cap: round2(d.remaining),
    remaining_cap_after: d.ok ? round2(d.remaining - amt) : null,
    treasury_balance: round2(toUsdc(bal)),
    approval_threshold: threshold,
    recipient_limit: recipientLimitOf(session, to),
    recipient_spent: round2(recipientSpent(session, to)),
    recipient_can_receive: recipientCanReceive,
  };
}

// Scheduled recurring payments (human-managed): the human creates a
// schedule in Settings; the server engine runs due schedules through the
// exact same customPay path as a manual payment, so agent cap, recipient
// allowlist, per-recipient limit and the approval threshold all still
// apply (above-threshold scheduled payments wait in the approval queue).
// Agents/API keys cannot create, pause, or delete schedules. The engine
// runs while this server process is alive; runs missed while it was down
// collapse into one run, never a burst. Testnet demo only.
export const MAX_SCHEDULES = 10;
export function createSchedule(session, input, now = Date.now()) {
  requireAgent(session, input?.agent);
  const amt = parseAmount(input?.amount);
  const to = assertRecipientAllowed(session, input?.recipient);
  const intervalHours = input?.intervalHours;
  if (!Number.isInteger(intervalHours) || intervalHours < 1 || intervalHours > 720) {
    throw new ApiError(400, "invalid_interval",
      "intervalHours must be an integer between 1 and 720");
  }
  const startInHours = input?.startInHours === undefined ? intervalHours : input.startInHours;
  if (typeof startInHours !== "number" || !Number.isFinite(startInHours) ||
      startInHours < 0 || startInHours > 720) {
    throw new ApiError(400, "invalid_interval",
      "startInHours must be between 0 and 720");
  }
  session.schedules = Array.isArray(session.schedules) ? session.schedules : [];
  if (session.schedules.length >= MAX_SCHEDULES) {
    throw new ApiError(400, "schedule_limit", `schedule limit reached (max ${MAX_SCHEDULES})`);
  }
  const schedule = {
    id: crypto.randomBytes(8).toString("hex"),
    agent: input.agent, amount: amt, recipient: to, intervalHours,
    nextRunAt: now + Math.round(startInHours * 3600_000),
    paused: false, createdAt: now, lastRunAt: null, lastResult: null, runs: 0,
  };
  session.schedules.push(schedule);
  return schedule;
}
export function scheduleAction(session, id, action) {
  session.schedules = Array.isArray(session.schedules) ? session.schedules : [];
  const schedule = session.schedules.find((x) => x.id === id);
  if (!schedule) throw new ApiError(404, "not_found", "schedule not found");
  if (action === "pause") schedule.paused = true;
  else if (action === "resume") schedule.paused = false;
  else if (action === "delete") {
    session.schedules = session.schedules.filter((x) => x.id !== id);
    return { deleted: id };
  } else {
    throw new ApiError(400, "invalid_action", "action must be create, pause, resume, or delete");
  }
  return schedule;
}
export function dueSchedules(session, now = Date.now()) {
  return (session.schedules || []).filter((x) => !x.paused && x.nextRunAt <= now);
}
// Engine core with injected payment function so it is fully testable
// without the chain. Returns one result record per schedule run.
export async function runDueSchedules(now = Date.now(),
  payFn = customPay, enqueueFn = enqueue, sessionsMap = sessions) {
  const results = [];
  for (const session of sessionsMap.values()) {
    if (!session.ready) continue;
    for (const schedule of dueSchedules(session, now)) {
      let record;
      try {
        const r = await enqueueFn(() =>
          payFn(session, schedule.agent, schedule.amount, schedule.recipient));
        record = { status: r.routed === "approval" ? "approval_requested" : "paid",
          at: now, hash: r.hash || null, requestId: r.id ?? null };
      } catch (e) {
        record = { status: "failed", at: now,
          error: String(e.code || e.message || e).slice(0, 200) };
      }
      schedule.lastRunAt = now;
      schedule.lastResult = record;
      schedule.runs = (schedule.runs || 0) + 1;
      // Advance past `now`, collapsing any missed runs into this one.
      do { schedule.nextRunAt += schedule.intervalHours * 3600_000; }
      while (schedule.nextRunAt <= now);
      results.push({ scheduleId: schedule.id, ...record });
    }
  }
  if (results.length) persistSessions();
  return results;
}

// Custom payment: at/below threshold pays automatically; above threshold is
// routed to the on-chain approval queue instead of paying directly.
async function customPay(session, key, amount, recipient = MERCHANT) {
  requireAgent(session, key);
  const amt = parseAmount(amount);
  const to = assertRecipientAllowed(session, recipient);
  const threshold = thresholdFor(session, key);
  if (amt > threshold) return createRequest(session, key, amt, to);
  return { ...(await agentPay(session, key, amt, null, to)), routed: "paid" };
}

async function decide(session, id, approve) {
  assertOwnerSession(session);
  if (!session.requestIds.includes(id)) {
    throw new ApiError(404, "not_found", "not your request");
  }
  const meta = (session.requestMeta || {})[id] || { agent: "ops" };
  const req = await simulate(policyOf(session), "get_request",
    [nativeToScVal(BigInt(id), { type: "u64" })]);
  const status = Number(req.status);
  if (status !== 0 && status !== 1) {
    throw new ApiError(409, "not_pending", "request is not pending");
  }
  if (approve) assertRecipientAllowed(session, meta.recipient || MERCHANT);
  if (approve && approvalExpired(meta)) {
    throw new ApiError(409, "approval_expired",
      "this approval request has expired — the agent must submit a fresh request");
  }
  const amount = toUsdc(req.amount);
  // Re-check the per-recipient limit before the approve transaction, so
  // an approval is never granted for a payment the limit would block.
  if (approve) assertRecipientLimit(session, meta.recipient || MERCHANT, amount, id);
  const name = agentName(session, meta.agent, session.agents[meta.agent]?.name || "Agent");
  if (!approve) {
    if (status === 1) {
      throw new ApiError(409, "already_approved",
        "request already approved — tap Approve to execute the payment");
    }
    assertSessionLive(session);
    const rj = await submit(Operation.invokeContractFunction({
      contract: policyOf(session), function: "reject",
      args: [nativeToScVal(BigInt(id), { type: "u64" })],
    }), session.owner);
    session.receipts.push({ title: "Request rejected by you", amount, hash: rj.hash, kind: "rejected", at: Date.now(), requestId: id, agent: meta.agent, agentName: name });
    return { action: "rejected", id, amount, rejectTx: rj.hash };
  }
  try {
    await checkPayable(session, meta.agent, amount);
  } catch (e) {
    // Same requestId so history groups this blocked attempt with the
    // request instead of showing a separate group.
    if (e.code === "cap_or_balance") recordBlocked(session, meta.agent, amount, { requestId: id });
    throw e;
  }
  let approveTx = null;
  if (status === 0) {
    assertSessionLive(session);
    const ap = await submit(Operation.invokeContractFunction({
      contract: policyOf(session), function: "approve",
      args: [nativeToScVal(BigInt(id), { type: "u64" })],
    }), session.owner);
    approveTx = ap.hash;
    session.receipts.push({ title: "Request approved by you", amount, hash: ap.hash, kind: "approved", at: Date.now(), requestId: id, agent: meta.agent, agentName: name });
  }
  // If this payment fails, the request stays APPROVED on-chain and the
  // queue keeps showing it (status 1) so Approve can be retried — the
  // approval is exact-match and consumed once, so retry cannot double-pay.
  const pay = await agentPay(session, meta.agent, amount, id, meta.recipient || MERCHANT);
  return { action: "approved+paid", id, amount, approveTx, payTx: pay.hash };
}

// Custom cap: set_spending_limit on the spending policy, authorized by the
// smart account owner rule — enforced on-chain from the next payment.
async function setCap(session, key, cap) {
  assertOwnerSession(session);
  const a = requireAgent(session, key);
  const amt = parseAmount(cap, "cap", 0.01, 1000);
  const ruleVal = await simulateRaw(session.wallet, "get_context_rule",
    [nativeToScVal(a.rule, { type: "u32" })]);
  assertSessionLive(session);
  const r = await walletInvoke(session.wallet, SPENDING_POLICY, "set_spending_limit", [
    nativeToScVal(stroops(amt), { type: "i128" }), ruleVal,
    new Address(session.wallet).toScVal(),
  ], 0, session.owner);
  a.cap = amt;
  const name = agentName(session, key, a.name);
  session.receipts.push({ title: `${name} cap set to ${amt} USDC`, amount: amt,
    hash: r.hash, kind: "settings", at: Date.now(), agent: key, agentName: name });
  return { agent: name, cap: amt, hash: r.hash };
}

// Custom approval threshold: set_threshold on the approval policy for every
// agent rule, owner-authorized — enforced on-chain. Partial failure tries
// to roll the already-changed rules back to the old threshold; if rollback
// also fails, the divergence is recorded per agent (thresholdByAgent) and
// payment routing uses each agent's actual on-chain threshold.
async function setThreshold(session, threshold) {
  assertOwnerSession(session);
  const amt = parseAmount(threshold, "threshold", 0, 1000);
  const old = session.threshold ?? THRESHOLD_USDC;
  const apply = async (key, value) => {
    assertSessionLive(session);
    return submit(Operation.invokeContractFunction({
      contract: policyOf(session), function: "set_threshold",
      args: [new Address(session.wallet).toScVal(),
        nativeToScVal(session.agents[key].rule, { type: "u32" }),
        nativeToScVal(stroops(value), { type: "i128" })],
    }), session.owner);
  };
  const hashes = [];
  const changed = [];
  try {
    for (const key of ["ops", "research", "shopping"]) {
      const r = await apply(key, amt);
      hashes.push(r.hash);
      changed.push(key);
    }
  } catch (e) {
    console.error("setThreshold partial failure after", changed.join(",") || "none",
      String(e.message || e).slice(0, 200));
    const stuck = [];
    for (const key of changed) {
      try { await apply(key, old); } catch { stuck.push(key); }
    }
    if (stuck.length === 0) {
      session.threshold = old;
      delete session.thresholdByAgent;
      throw new ApiError(502, "threshold_failed",
        "threshold change failed partway and was rolled back — your threshold is unchanged");
    }
    session.thresholdByAgent = Object.fromEntries(AGENT_KEYS.map((k) =>
      [k, stuck.includes(k) ? amt : (session.thresholdByAgent?.[k] ?? old)]));
    session.threshold = old;
    throw new ApiError(502, "threshold_partial",
      `threshold change partially applied: ${stuck.join(", ")} now use ${amt} USDC, ` +
      `the other agents still use ${old} USDC — routing follows each agent's actual threshold`);
  }
  session.threshold = amt;
  delete session.thresholdByAgent;
  session.receipts.push({ title: `Approval threshold set to ${amt} USDC`, amount: amt,
    hash: hashes[0], kind: "settings", at: Date.now() });
  return { threshold: amt, hashes };
}

// ---------- external agent API (narrow v1) ----------
// Three endpoints for an external agent using the pool; management stays
// in the dashboard. Recipient fixed to the demo merchant on testnet.
const agentApi = createAgentApi({
  sessions, enqueue, customPay, checkPayable, spending, simulatePayment,
  merchant: MERCHANT,
  agentName, persist: persistSessions,
  rateLimitPerMinute: envPositiveInt("API_RATE_LIMIT_PER_MINUTE", 30),
  ipRateLimitPerMinute: envPositiveInt("API_IP_RATE_LIMIT_PER_MINUTE", 120),
  getRequest: async (session, id) => {
    const r = await simulate(policyOf(session), "get_request",
      [nativeToScVal(BigInt(id), { type: "u64" })]);
    return { amount: toUsdc(r.amount), status: Number(r.status) };
  },
});

// Bounded JSON body reader for ALL POST routes (16KB). Invalid JSON is a
// 400, an oversized body a 413 — never a 500.
async function readJson(req, limit = 16384) {
  let body = "";
  for await (const chunk of req) {
    body += chunk;
    if (body.length > limit) throw new ApiError(413, "too_large", "request body too large");
  }
  if (!body) return {};
  let parsed;
  try { parsed = JSON.parse(body); }
  catch { throw new ApiError(400, "invalid_json", "body must be valid JSON"); }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ApiError(400, "invalid_body", "JSON object body required");
  }
  return parsed;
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
const isHttps = (req) =>
  String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim() === "https" ||
  Boolean(req.socket.encrypted);
// Secure only when actually https (or forced): forcing it on plain-http
// localhost would silently break the session cookie in local testing.
const cookieAttrs = (req) =>
  `HttpOnly; Path=/; SameSite=Lax${isHttps(req) || process.env.COOKIE_SECURE === "1" ? "; Secure" : ""}`;
const sessionCookie = (req, id) =>
  `ac_session=${id}; ${cookieAttrs(req)}; Max-Age=604800`;
const clearedCookie = (req) => `ac_session=; ${cookieAttrs(req)}; Max-Age=0`;

const sessionOf = (req) => {
  const m = /(?:^|;\s*)ac_session=([a-f0-9]{32})/.exec(req.headers.cookie || "");
  if (!m) return null;
  const s = sessions.get(m[1]);
  if (!s) return null;
  if (Date.now() - (s.createdAt || 0) > SESSION_TTL_MS) {
    sessions.delete(m[1]);
    return null;
  }
  return s;
};
// Client IP: X-Real-IP when it is a valid IP (set by the platform edge),
// else the LAST X-Forwarded-For entry (the one the edge appended; the
// first is client-supplied and spoofable), else the socket address.
export function clientIpFrom(headers, remoteAddress) {
  const real = String(headers["x-real-ip"] || "").trim();
  if (net.isIP(real)) return real;
  const xff = String(headers["x-forwarded-for"] || "").split(",").pop().trim();
  if (net.isIP(xff)) return xff;
  return remoteAddress || "?";
}
const clientIp = (req) => clientIpFrom(req.headers, req.socket.remoteAddress);

// Security headers on every response. app.html is one inline script/style
// file with no external resources, so CSP allows inline script/style but
// nothing external, and framing is denied outright.
function securityHeaders(req, res) {
  res.setHeader("Content-Security-Policy",
    "default-src 'self'; script-src 'self' 'unsafe-inline'; " +
    "style-src 'self' 'unsafe-inline'; img-src 'self' data:; " +
    "connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Frame-Options", "DENY");
  if (isHttps(req)) {
    res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }
}

// CSRF guard for cookie-authenticated dashboard POSTs: a foreign Origin
// is rejected; same-origin and Origin-less (curl/tests) pass. SameSite=Lax
// already blocks cross-site POST cookies; this is defense in depth.
function originOk(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try { return new URL(origin).host === req.headers.host; }
  catch { return false; }
}

const WRITE_PATHS = ["/api/pay", "/api/request", "/api/decide", "/api/cap",
  "/api/threshold", "/api/settings", "/api/keys", "/api/keys/revoke",
  "/api/schedules"];

async function handler(req, res) {
  securityHeaders(req, res);
  try {
    const url = new URL(req.url, "http://x");
    if (req.method === "POST" && url.pathname.startsWith("/api/") && !originOk(req)) {
      return json(res, 403, { error: "cross-origin request rejected", code: "origin_forbidden" });
    }
    if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/app" ||
        /^\/app\/(dashboard|card|history|settings)\/?$/.test(url.pathname))) {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      return res.end(page());
    }
    if (url.pathname === "/healthz") {
      // Liveness only — pool balances/session counts are not public.
      return json(res, 200, { ok: true });
    }
    if (url.pathname === "/api/state" && req.method === "GET") {
      const s = sessionOf(req);
      return json(res, 200, s && s.ready ? await sessionState(s) : EXAMPLE_STATE);
    }
    if (url.pathname === "/api/history/export" && req.method === "GET") {
      const s = sessionOf(req);
      if (!s || !s.ready) return json(res, 401, { error: "create your demo account first" });
      const agentParam = url.searchParams.get("agent");
      const format = url.searchParams.get("format") || "csv";
      if (format !== "csv" && format !== "json") {
        throw new ApiError(400, "invalid_format", "format must be csv or json");
      }
      const rows = historyRows(s, agentParam === null || agentParam === "all"
        ? null : agentParam);
      const label = agentParam && agentParam !== "all" ? agentParam : "all-agents";
      res.writeHead(200, {
        "Content-Type": format === "csv" ? "text/csv; charset=utf-8" : "application/json",
        "Content-Disposition": `attachment; filename="agentcard-history-${label}.${format}"`,
        "Cache-Control": "no-store",
      });
      return res.end(format === "csv" ? historyCsv(rows)
        : JSON.stringify({ agent: label, exported_at: new Date().toISOString(), rows }, null, 2));
    }
    if (url.pathname === "/api/provision" && req.method === "POST") {
      await readJson(req); // bounded drain; body unused
      if (!fee) return json(res, 503, { error: "demo provisioning not configured" });
      const existing = sessionOf(req);
      if (existing && existing.ready) return json(res, 200, { job: "done" });
      const ip = clientIp(req);
      // Re-click / refresh while provisioning is in flight: resume the SAME
      // job instead of starting a new one (that made loading appear to
      // restart from step one and burned another rate-limit slot).
      if (existing && existing.jobToken) {
        const running = jobs.get(existing.jobToken);
        if (running && !running.done) {
          return json(res, 200, { job: existing.jobToken, resumed: true });
        }
      }
      // Two tabs / double-click without a cookie yet: one provisioning
      // per IP at a time, the second is told to wait instead of silently
      // creating (and funding) a second account.
      const activeToken = activeProvisionByIp.get(ip);
      if (activeToken && jobs.get(activeToken) && !jobs.get(activeToken).done) {
        return json(res, 409, {
          error: "A demo account is already being created from your network — please wait for it to finish, then refresh.",
          code: "provision_in_progress",
        });
      }
      const limit = rateLimitInfo(ip);
      if (limit.limited) {
        const mins = Math.max(1, Math.ceil(limit.retryAfterSeconds / 60));
        return json(res, 429, {
          error: `Demo accounts are busy right now — please try again in about ${mins} minute${mins === 1 ? "" : "s"}. (A rate limit protects the shared testnet faucet.)`,
          retryAfterSeconds: limit.retryAfterSeconds,
        }, { "Retry-After": String(limit.retryAfterSeconds) });
      }
      if (queueDepth >= QUEUE.max) {
        return json(res, 503, { error: "the demo is busy right now — please retry in a moment", code: "queue_full" });
      }
      const logEntry = { ip, at: Date.now() };
      provisionLog.push(logEntry);
      console.log(`provision start ip=${ip} inWindow=${provisionLog.length}`);
      const id = crypto.randomBytes(16).toString("hex");
      const jobToken = crypto.randomBytes(16).toString("hex");
      const session = { id, jobToken, ready: false, requestIds: [], requestMeta: {}, receipts: [], threshold: THRESHOLD_USDC, createdAt: Date.now(), apiKeys: {}, idempotency: {}, allowlist: [], recipientLimits: {}, schedules: [] };
      sessions.set(id, session);
      const job = { step: "Queued — starting shortly", stepIndex: 0, done: false,
        error: null, sessionId: id, ip, rotated: false,
        startedAt: Date.now(), updatedAt: Date.now() };
      jobs.set(jobToken, job);
      activeProvisionByIp.set(ip, jobToken);
      const finishJob = () => {
        if (activeProvisionByIp.get(ip) === jobToken) activeProvisionByIp.delete(ip);
      };
      enqueue(() => provision(session, (s, idx) => {
          job.step = s;
          // Monotonic: progress never moves backwards.
          if (typeof idx === "number") job.stepIndex = Math.max(job.stepIndex, idx);
          job.updatedAt = Date.now();
        }))
        .then(() => { job.done = true; job.stepIndex = 5; job.updatedAt = Date.now(); finishJob();
          if (!persistSessions()) console.error("provisioned session persist FAILED (live in memory only)");
          checkPool();
          console.log(`provision ok ip=${ip} wallet=${session.wallet}`); })
        .catch(async (e) => {
          console.error(`provision failed ip=${ip}:`, String(e.message || e).slice(0, 200));
          job.done = true; job.error = "provisioning failed — please try again";
          job.updatedAt = Date.now(); finishJob();
          sessions.delete(id);
          await cleanupOrphan(session, ip).catch(() => {});
          // Failed provisioning still counts toward the hourly quota:
          // refunding it would let an attacker burn the faucet/pool by
          // forcing failures. 10/hour/IP is generous for a legit retry.
        });
      return json(res, 202, { job: jobToken }, {
        "Set-Cookie": sessionCookie(req, id),
      });
    }
    const jobMatch = /^\/api\/provision\/([a-f0-9]{32}|done)$/.exec(url.pathname);
    if (jobMatch && req.method === "GET") {
      if (jobMatch[1] === "done") return json(res, 200, { done: true, step: "Your AgentCard is live", stepIndex: 5, error: null });
      const job = jobs.get(jobMatch[1]);
      if (!job) return json(res, 404, { error: "unknown job" });
      // Status only — never credentials or the session id.
      const body = { done: job.done, step: job.step, stepIndex: job.stepIndex, error: job.error };
      if (job.done && !job.error && !job.rotated) {
        // Rotate the session id at the moment provisioning completes:
        // the pre-provisioning cookie value dies here and the client
        // continues with a fresh one (same session, new id).
        job.rotated = true;
        const session = sessions.get(job.sessionId);
        if (session && session.ready) {
          const newId = crypto.randomBytes(16).toString("hex");
          sessions.delete(job.sessionId);
          session.id = newId;
          delete session.jobToken;
          sessions.set(newId, session);
          job.sessionId = newId;
          if (!persistSessions()) console.error("session rotation persist FAILED (rotated in memory)");
          return json(res, 200, body, { "Set-Cookie": sessionCookie(req, newId) });
        }
      }
      return json(res, 200, body);
    }
    if (url.pathname === "/api/simulate" && req.method === "POST") {
      // Read-only simulation: no transaction, no receipt, no state change.
      const s = sessionOf(req);
      if (!s || !s.ready) return json(res, 401, { error: "create your demo account first" });
      const retry = dashboardWriteRetry(s.id);
      if (retry) {
        return json(res, 429, { error: "too many requests — please slow down", code: "rate_limited" },
          { "Retry-After": String(retry) });
      }
      const input = await readJson(req);
      requireAgent(s, input.agent);
      const amt = parseAmount(input.amount);
      return json(res, 200, await simulatePayment(s, input.agent, amt, input.recipient));
    }
    if ((url.pathname === "/api/owner/challenge" ||
         url.pathname === "/api/owner/verify") && req.method === "POST") {
      // Human session only. Challenge is single-use, 5-minute expiry;
      // only a public key + signature come back, never a secret.
      const s = sessionOf(req);
      if (!s || !s.ready) return json(res, 401, { error: "create your demo account first" });
      assertOwnerSession(s);
      const retry = dashboardWriteRetry(s.id);
      if (retry) {
        return json(res, 429, { error: "too many requests — please slow down", code: "rate_limited" },
          { "Retry-After": String(retry) });
      }
      const input = await readJson(req);
      if (url.pathname === "/api/owner/challenge") {
        return json(res, 200, createOwnerChallenge(s));
      }
      const identity = verifyOwnerChallenge(s, input.challenge_id,
        input.public_key, input.signature);
      if (!persistSessions()) {
        return json(res, 500, {
          error: "key control proven for this session but could not be saved persistently",
          code: "persist_failed",
        });
      }
      return json(res, 200, { ok: true, ownerIdentity: identity });
    }
    if (url.pathname === "/api/logout" && req.method === "POST") {
      await readJson(req);
      const s = sessionOf(req);
      if (s) {
        agentApi.revokeAllApiKeys(s);
        sessions.delete(s.id);
        if (!persistSessions()) {
          // Deleted in memory, but the on-disk copy could resurrect the
          // session after a restart — say so honestly instead of
          // claiming a clean logout.
          return json(res, 500, {
            error: "logged out on this server, but persistent deletion failed — " +
              "the session could reappear after a restart; please log out again",
            code: "persist_failed",
          }, { "Set-Cookie": clearedCookie(req) });
        }
      }
      return json(res, 200, { ok: true }, { "Set-Cookie": clearedCookie(req) });
    }
    // Rate limit every mutating dashboard endpoint per session.
    if (WRITE_PATHS.includes(url.pathname) && req.method === "POST") {
      const s = sessionOf(req);
      if (!s || !s.ready) return json(res, 401, { error: "create your demo account first" });
      const retry = dashboardWriteRetry(s.id);
      if (retry) {
        return json(res, 429, { error: "too many requests — please slow down", code: "rate_limited" },
          { "Retry-After": String(retry) });
      }
      const input = await readJson(req);
      if (url.pathname === "/api/settings") {
        return handleSettings(req, res, s, input);
      }
      if (url.pathname === "/api/schedules") {
        // Human-managed only (session cookie + owner check); agents and
        // API keys have no schedule route at all.
        assertOwnerSession(s);
        const result = input.action === "create"
          ? { schedule: createSchedule(s, input) }
          : { schedule: scheduleAction(s, input.id, input.action) };
        if (!persistSessions()) {
          return json(res, 500, {
            error: "schedule change applied for this session but could not be saved persistently",
            code: "persist_failed",
          });
        }
        return json(res, 200, { ok: true, ...result, schedules: s.schedules || [] });
      }
      if (url.pathname === "/api/keys" || url.pathname === "/api/keys/revoke") {
        // Dashboard-only (session cookie): the human creates/revokes the
        // per-agent API key. The key is returned exactly once, here.
        assertOwnerSession(s);
        const result = url.pathname === "/api/keys"
          ? agentApi.createApiKey(s, input.agent)
          : agentApi.revokeApiKey(s, input.agent);
        return json(res, 200, result);
      }
      // Validate strictly BEFORE queueing so junk never occupies the chain.
      let action;
      if (url.pathname === "/api/pay") {
        requireAgent(s, input.agent);
        const amt = parseAmount(input.amount);
        const to = assertRecipientAllowed(s, input.recipient);
        action = () => customPay(s, input.agent, amt, to);
      } else if (url.pathname === "/api/request") {
        const agent = input.agent === undefined ? "ops" : input.agent;
        requireAgent(s, agent);
        const amt = input.amount === undefined ? DEMO_REQUEST_USDC : parseAmount(input.amount);
        const to = assertRecipientAllowed(s, input.recipient);
        action = () => createRequest(s, agent, amt, to);
      } else if (url.pathname === "/api/cap") {
        requireAgent(s, input.agent);
        const cap = parseAmount(input.cap, "cap", 0.01, 1000);
        action = () => setCap(s, input.agent, cap);
      } else if (url.pathname === "/api/threshold") {
        const t = parseAmount(input.threshold, "threshold", 0, 1000);
        action = () => setThreshold(s, t);
      } else { // /api/decide
        if (typeof input.id !== "number" || !Number.isInteger(input.id) || input.id < 0) {
          throw new ApiError(400, "invalid_id", "id must be a non-negative integer");
        }
        if (typeof input.approve !== "boolean") {
          throw new ApiError(400, "invalid_approve", "approve must be a boolean");
        }
        action = () => decide(s, input.id, input.approve);
      }
      // Queued work revalidates the session right before submit (inside
      // the actions); a logout that lands while queued cancels it.
      const before = JSON.stringify([s.receipts.length, s.requestIds.length,
        s.threshold, s.thresholdByAgent || null]);
      let result, actionError = null;
      try { result = await enqueue(action); }
      catch (e) { actionError = e; }
      // Persist only when something actually changed (receipts may have
      // changed even on a blocked/partial failure). A persist failure
      // never turns an on-chain success into a reported total failure.
      const changed = !actionError || before !== JSON.stringify(
        [s.receipts.length, s.requestIds.length, s.threshold, s.thresholdByAgent || null]);
      const persisted = changed ? persistSessions() : true;
      if (actionError) throw actionError;
      if (!persisted) {
        console.error("dashboard write succeeded but persist FAILED");
        result = { ...result, persist_warning:
          "completed on-chain but could not be persisted — history may not survive a restart" };
      }
      return json(res, 200, result);
    }
    if (url.pathname.startsWith("/v1/")) {
      let body = null;
      if (req.method === "POST") body = await readJson(req);
      const out = await agentApi.handle(req.method, url.pathname, req.headers, body, clientIp(req));
      return json(res, out.status, out.body, out.headers);
    }
    return json(res, 404, { error: "not found" });
  } catch (e) {
    if (e instanceof ApiError) {
      return json(res, e.status, { error: e.message, code: e.code }, e.headers || {});
    }
    if (/rejected by contract/.test(String(e.message || e))) {
      return json(res, 422, { error: String(e.message).slice(0, 300), code: "rejected_by_contract" });
    }
    // Internal detail goes to the server log only; the client gets a
    // generic message (plus ambiguity honesty for submitted txs).
    console.error("dashboard internal error:", String(e.stack || e.message || e).slice(0, 500));
    if (e.ambiguous) {
      return json(res, 502, {
        error: "the transaction was submitted but confirmation is unclear — " +
          "check history/the explorer before retrying",
        code: "ambiguous", tx_hash: e.txHash || null,
      });
    }
    return json(res, 500, { error: "internal error", code: "internal" });
  }
}

function handleSettings(req, res, s, input) {
  assertOwnerSession(s);
  const clean = (v) => String(v).replace(/[\u0000-\u001f<>]/g, "").trim();
  if (input.displayName !== undefined) {
    if (typeof input.displayName !== "string") {
      throw new ApiError(400, "invalid_name", "displayName must be a string");
    }
    const name = clean(input.displayName);
    if (name.length > 40) {
      throw new ApiError(400, "name_too_long", "displayName must be at most 40 characters");
    }
    if (name) s.displayName = name;
    else delete s.displayName; // reset to default
  }
  if (input.agentNames !== undefined) {
    if (!input.agentNames || typeof input.agentNames !== "object" || Array.isArray(input.agentNames)) {
      throw new ApiError(400, "invalid_name", "agentNames must be an object");
    }
    s.agentNames = s.agentNames || {};
    for (const [key, value] of Object.entries(input.agentNames)) {
      if (!AGENT_KEYS.includes(key)) {
        throw new ApiError(400, "unknown_agent", "unknown agent");
      }
      if (typeof value !== "string") {
        throw new ApiError(400, "invalid_name", "agent name must be a string");
      }
      const name = clean(value);
      if (name.length > 32) {
        throw new ApiError(400, "name_too_long", "agent name must be at most 32 characters");
      }
      if (name) s.agentNames[key] = name;
      else delete s.agentNames[key]; // reset to default
    }
  }
  if (input.allowlistAdd !== undefined || input.allowlistRemove !== undefined) {
    const addr = input.allowlistAdd !== undefined ? input.allowlistAdd : input.allowlistRemove;
    if (!validRecipient(addr)) {
      throw new ApiError(400, "invalid_recipient",
        "recipient must be a valid Stellar testnet account (G…) or contract (C…) address");
    }
    s.allowlist = allowlistOf(s).slice();
    if (input.allowlistAdd !== undefined) {
      if (addr !== MERCHANT && !s.allowlist.includes(addr)) {
        if (s.allowlist.length >= MAX_ALLOWLIST) {
          throw new ApiError(400, "allowlist_full", `allowlist is full (max ${MAX_ALLOWLIST})`);
        }
        s.allowlist.push(addr);
      }
    } else {
      s.allowlist = s.allowlist.filter((x) => x !== addr);
      if (s.recipientLimits) delete s.recipientLimits[addr];
    }
  }
  if (input.recipientLimitSet !== undefined || input.recipientLimitRemove !== undefined) {
    const spec = input.recipientLimitSet !== undefined
      ? input.recipientLimitSet : input.recipientLimitRemove;
    const addr = typeof spec === "string" ? spec : spec?.address;
    if (!validRecipient(addr)) {
      throw new ApiError(400, "invalid_recipient",
        "recipient must be a valid Stellar testnet account (G…) or contract (C…) address");
    }
    if (!recipientAllowed(s, addr)) {
      throw new ApiError(403, "recipient_not_allowlisted",
        "add the recipient to your allowlist before setting a per-recipient limit");
    }
    s.recipientLimits = { ...(s.recipientLimits || {}) };
    if (input.recipientLimitSet !== undefined) {
      s.recipientLimits[addr] = parseAmount(spec?.limit, "recipient limit", 0.01, 1000);
    } else {
      delete s.recipientLimits[addr];
    }
  }
  if (!persistSessions()) {
    return json(res, 500, {
      error: "settings applied for this session but could not be saved persistently",
      code: "persist_failed",
    });
  }
  return json(res, 200, { ok: true, displayName: s.displayName || "Demo User",
    agentNames: s.agentNames || {}, allowlist: allowlistOf(s),
    recipientLimits: s.recipientLimits || {}, schedules: s.schedules || [] });
}

export const httpServer = http.createServer(handler);

// Test hooks (in-process only; nothing here is reachable over HTTP).
export const __test = {
  sessions, jobs, activeProvisionByIp, provisionLog, writeHits, QUEUE,
  enqueue, sweep, persistSessions, loadSessions, dashboardWriteRetry,
  assertSessionLive, rateLimitInfo,
  setStorePath(p) { SESSION_STORE_PATH = p; },
  getStorePath() { return SESSION_STORE_PATH; },
};

const isMain = process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  httpServer.listen(PORT, () => {
    console.log("agentcard dashboard on", PORT);
    loadSessions();
    checkPool();
    setInterval(() => checkPool(), 5 * 60_000).unref();
    setInterval(() => sweep(), 10 * 60_000).unref();
    // Scheduled recurring payments engine (testnet demo): due schedules
    // run through customPay, so caps/allowlist/limits/threshold apply.
    const runSchedules = () => runDueSchedules().catch((e) =>
      console.error("schedule engine failed:", String(e.message || e).slice(0, 200)));
    setTimeout(runSchedules, 10_000).unref();
    setInterval(runSchedules, 60_000).unref();
  });
}
