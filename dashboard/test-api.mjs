// AgentCard external agent API checks (23 Dec 2026).
// Unit/integration checks over agent-api.mjs with a fake pool that
// mirrors the on-chain rules (cap, threshold, approval queue), plus
// static wiring checks over server.mjs/app.html. No chain, no network.
// Run: node test-api.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createAgentApi, hashApiKey, ApiError } from "./agent-api.mjs";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const server = fs.readFileSync(path.join(DIR, "server.mjs"), "utf8");
const html = fs.readFileSync(path.join(DIR, "app.html"), "utf8");

let pass = 0, fail = 0;
function check(name, cond, extra = "") {
  if (cond) { pass++; } else { fail++; console.log("FAIL:", name, extra); }
}

// ---- fake pool mirroring server.mjs semantics ----
function makeWorld({ rateLimitPerMinute = 30, ipRateLimitPerMinute = 120,
  persistImpl = null, onCheckPayable = null } = {}) {
  let persistCount = 0, persistFails = false;
  const session = {
    id: "s1", ready: true, wallet: "CFAKEWALLET", threshold: 25,
    agentNames: {}, requestIds: [], requestMeta: {}, receipts: [],
    apiKeys: {}, idempotency: {}, allowlist: [],
    agents: {
      research: { name: "Research Agent", rule: 2, cap: 30 },
      shopping: { name: "Shopping Agent", rule: 3, cap: 10 },
      ops: { name: "Ops Agent", rule: 1, cap: 50 },
    },
  };
  const used = { research: 0, shopping: 0, ops: 0 };
  const requests = new Map(); // id -> {agent, amount, status}
  let nextId = 1, payCalls = 0, failNextPay = false, failMode = null;
  let chain = Promise.resolve();
  const enqueue = (fn) => { const r = chain.then(fn, fn); chain = r.catch(() => {}); return r; };

  const spending = async (wallet, rule) => {
    const key = Object.keys(session.agents).find((k) => session.agents[k].rule === rule);
    return { used: used[key], cap: session.agents[key].cap };
  };
  const checkPayable = async (s, key, amt) => {
    if (onCheckPayable) onCheckPayable();
    const sp = await spending(s.wallet, s.agents[key].rule);
    if (amt > sp.cap - sp.used + 1e-9) {
      throw new Error(`${s.agents[key].name} has ${Math.max(sp.cap - sp.used, 0).toFixed(2)} USDC of cap left`);
    }
  };
  const customPay = async (s, key, amt, recipient = "CDEMO-MERCHANT") => {
    if (recipient !== "CDEMO-MERCHANT" && !(s.allowlist || []).includes(recipient)) {
      const e = new ApiError(403, "recipient_not_allowlisted", "recipient is not on your allowlist");
      e.definitive = true; throw e;
    }
    const rLimit = s.recipientLimits?.[recipient];
    if (typeof rLimit === "number") {
      const spent = s.receipts.filter((r) => r.kind === "paid" &&
        (r.recipient || "CDEMO-MERCHANT") === recipient)
        .reduce((sum, r) => sum + r.amount, 0);
      if (spent + amt > rLimit + 1e-9) {
        const e = new ApiError(403, "recipient_limit_exceeded",
          "amount exceeds per-recipient limit");
        e.definitive = true; throw e;
      }
    }
    payCalls++;
    if (failNextPay) { failNextPay = false; throw new Error("network blew up mid-payment"); }
    if (failMode) { const m = failMode; failMode = null;
      if (m === "rejected") throw new Error("rejected by contract: Error(Contract, #7)");
      if (m === "pending") throw new ApiError(422, "pending_limit", "too many pending"); }
    if (amt > s.threshold) {
      const id = nextId++;
      requests.set(id, { agent: key, amount: amt, status: 0 });
      s.requestIds.push(id);
      s.requestMeta[id] = { agent: key, recipient };
      s.receipts.push({ title: `${s.agents[key].name} requested approval (#${id})`,
        amount: amt, hash: "reqtx" + id, kind: "request", at: Date.now(), requestId: id, agent: key });
      return { id, hash: "reqtx" + id, amount: amt, agent: s.agents[key].name, routed: "approval", recipient };
    }
    used[key] += amt;
    s.receipts.push({ title: `${s.agents[key].name} paid`, amount: amt,
      hash: "paytx" + payCalls, kind: "paid", at: Date.now(), agent: key, recipient });
    return { hash: "paytx" + payCalls, amount: amt, agent: s.agents[key].name, routed: "paid", recipient };
  };
  // Mirrors dashboard decide(): human approve executes, reject kills.
  const decide = (id, approve) => {
    const r = requests.get(id);
    if (!r || r.status !== 0) throw new Error("request is not pending");
    if (!approve) {
      r.status = 2;
      session.receipts.push({ title: "Request rejected by you", amount: r.amount,
        hash: "rejtx" + id, kind: "rejected", at: Date.now(), requestId: id, agent: r.agent });
      return { action: "rejected" };
    }
    r.status = 3;
    used[r.agent] += r.amount;
    session.receipts.push({ title: "Request approved by you", amount: r.amount,
      hash: "apptx" + id, kind: "approved", at: Date.now(), requestId: id, agent: r.agent });
    session.receipts.push({ title: `${session.agents[r.agent].name} paid`, amount: r.amount,
      hash: "paytx-appr" + id, kind: "paid", at: Date.now(), agent: r.agent, requestId: id });
    return { action: "approved+paid" };
  };

  // Read-only simulation mirroring server.mjs simulationDecision.
  const simulatePayment = async (s, key, amt, recipient = "CDEMO-MERCHANT") => {
    const cap = s.agents[key].cap, remaining = Math.max(cap - used[key], 0);
    const reasons = [];
    const allowed = recipient === "CDEMO-MERCHANT" || (s.allowlist || []).includes(recipient);
    if (!allowed) reasons.push("recipient is not on the human-managed allowlist");
    const limit = s.recipientLimits?.[recipient];
    if (typeof limit === "number") {
      const spent = s.receipts.filter((r) => r.kind === "paid" &&
        (r.recipient || "CDEMO-MERCHANT") === recipient)
        .reduce((sum, r) => sum + r.amount, 0);
      if (spent + amt > limit + 1e-9) reasons.push("amount exceeds per-recipient limit");
    }
    if (amt > remaining + 1e-9) reasons.push("amount exceeds remaining agent cap");
    const ok = reasons.length === 0;
    return { simulated: true, transaction_created: false, state_changed: false,
      ok, route: !ok ? "rejected" : amt > s.threshold ? "approval" : "automatic",
      reasons, agent: key, amount: amt, recipient, recipient_allowed: allowed,
      cap, used: used[key], remaining_cap: remaining,
      remaining_cap_after: ok ? remaining - amt : null,
      approval_threshold: s.threshold };
  };
  const sessionsMap = new Map([[session.id, session]]);
  const api = createAgentApi({
    sessions: sessionsMap,
    enqueue, customPay, checkPayable, spending, simulatePayment,
    getRequest: async (s, id) => requests.get(id),
    merchant: "CDEMO-MERCHANT",
    agentName: (s, key, fallback) => (s.agentNames && s.agentNames[key]) || fallback,
    rateLimitPerMinute, ipRateLimitPerMinute,
    persist: () => { persistCount++;
      if (persistFails) return false;
      return persistImpl ? persistImpl() : true; },
  });
  const call = (method, pathname, key, body, ip = "203.0.113.7") => api.handle(
    method, pathname, key ? { authorization: `Bearer ${key}` } : {}, body, ip);
  return { session, used, requests, api, call, decide, sessionsMap,
    get payCalls() { return payCalls; },
    get persistCount() { return persistCount; },
    set failNextPay(v) { failNextPay = v; },
    set failMode(v) { failMode = v; },
    set persistFails(v) { persistFails = v; } };
}

// ---- key lifecycle ----
{
  const w = makeWorld();
  const created = w.api.createApiKey(w.session, "ops");
  check("key: returned once with testnet prefix", /^ac_test_/.test(created.api_key));
  check("key: stored as hash only",
    w.session.apiKeys.ops.hash === hashApiKey(created.api_key) &&
    !JSON.stringify(w.session.apiKeys).includes(created.api_key));
  const meta = w.api.apiKeyMetadata(w.session);
  check("key: metadata exposes existence, never hash",
    meta.ops.exists === true && !("hash" in meta.ops) && meta.research.exists === false);

  const wrong = await w.call("GET", "/v1/agent", "ac_test_wrongwrongwrong");
  check("auth: wrong key -> 401", wrong.status === 401);
  const missing = await w.call("GET", "/v1/agent", null);
  check("auth: missing key -> 401", missing.status === 401);

  const info = await w.call("GET", "/v1/agent", created.api_key);
  check("agent: cap/used/remaining/threshold",
    info.status === 200 && info.body.cap === 50 && info.body.used === 0 &&
    info.body.remaining === 50 && info.body.approval_threshold === 25 &&
    info.body.recipient_kind === "demo_merchant");

  // Replace: old key dies immediately.
  const replaced = w.api.createApiKey(w.session, "ops");
  check("key: replace issues a different key", replaced.api_key !== created.api_key);
  check("key: replaced old key -> 401",
    (await w.call("GET", "/v1/agent", created.api_key)).status === 401);
  check("key: new key works",
    (await w.call("GET", "/v1/agent", replaced.api_key)).status === 200);

  // Revoke.
  check("key: revoke reports existed", w.api.revokeApiKey(w.session, "ops").revoked === true);
  check("key: revoked key -> 401",
    (await w.call("GET", "/v1/agent", replaced.api_key)).status === 401);
  check("key: revoke again is a no-op", w.api.revokeApiKey(w.session, "ops").revoked === false);

  // Logout path: revokeAll + session removal.
  const k2 = w.api.createApiKey(w.session, "research").api_key;
  w.api.revokeAllApiKeys(w.session);
  check("logout: revokeAll kills every key",
    (await w.call("GET", "/v1/agent", k2)).status === 401 &&
    Object.keys(w.session.apiKeys).length === 0);

  let threw = false;
  try { w.api.createApiKey(w.session, "nope"); } catch { threw = true; }
  check("key: unknown agent rejected", threw);
}

// ---- payments: small, approval, reject, cap, idempotency ----
{
  const w = makeWorld();
  const opsKey = w.api.createApiKey(w.session, "ops").api_key;
  const shopKey = w.api.createApiKey(w.session, "shopping").api_key;

  const small = await w.call("POST", "/v1/payments", opsKey,
    { amount: 5, idempotency_key: "order-0001" });
  check("pay: small payment paid automatically",
    small.status === 201 && small.body.status === "paid" && small.body.tx_hash &&
    small.body.recipient_kind === "demo_merchant" && w.used.ops === 5);
  check("pay: recorded in the same history as the demo",
    w.session.receipts.some((r) => r.kind === "paid" && r.amount === 5 && r.agent === "ops"));

  const replay = await w.call("POST", "/v1/payments", opsKey,
    { amount: 5, idempotency_key: "order-0001" });
  check("idempotency: retry replays, never pays twice",
    replay.status === 200 && replay.body.replayed === true &&
    replay.body.tx_hash === small.body.tx_hash && w.used.ops === 5);
  const conflict = await w.call("POST", "/v1/payments", opsKey,
    { amount: 6, idempotency_key: "order-0001" });
  check("idempotency: same key different amount -> 409",
    conflict.status === 409 && w.used.ops === 5);
  check("idempotency: missing key -> 400",
    (await w.call("POST", "/v1/payments", opsKey, { amount: 5 })).status === 400);
  check("pay: non-allowlisted recipient refused, unknown field refused",
    (await w.call("POST", "/v1/payments", opsKey,
      { amount: 5, idempotency_key: "order-0002", recipient: "CXYZ" })).status === 403 &&
    (await w.call("POST", "/v1/payments", opsKey,
      { amount: 5, idempotency_key: "order-0003", cap: 999 })).status === 400);
  check("pay: string/boolean amount -> 400",
    (await w.call("POST", "/v1/payments", opsKey,
      { amount: "5", idempotency_key: "order-0004" })).status === 400 &&
    (await w.call("POST", "/v1/payments", opsKey,
      { amount: true, idempotency_key: "order-0005" })).status === 400);
  check("pay: unknown field -> 400",
    (await w.call("POST", "/v1/payments", opsKey,
      { amount: 1, idempotency_key: "order-0006", note: "hi" })).status === 400);
  check("pay: invalid amount -> 400",
    (await w.call("POST", "/v1/payments", opsKey,
      { amount: -3, idempotency_key: "order-0003" })).status === 400);

  // Concurrent duplicate retries: exactly one debit.
  const [c1, c2] = await Promise.all([
    w.call("POST", "/v1/payments", opsKey, { amount: 2, idempotency_key: "order-race" }),
    w.call("POST", "/v1/payments", opsKey, { amount: 2, idempotency_key: "order-race" }),
  ]);
  check("idempotency: concurrent duplicates debit once",
    w.used.ops === 7 && [c1, c2].filter((r) => r.body.replayed).length === 1);

  // Above threshold -> approval queue; human approve pays; status follows.
  const big = await w.call("POST", "/v1/payments", opsKey,
    { amount: 30, idempotency_key: "order-big-1" });
  check("pay: above threshold enters approval, no debit yet",
    big.status === 201 && big.body.status === "pending_approval" &&
    big.body.request_id > 0 && w.used.ops === 7);
  const st1 = await w.call("GET", `/v1/payments/${big.body.request_id}`, opsKey);
  check("status: pending_approval", st1.body.status === "pending_approval" && st1.body.amount === 30);
  check("status: another agent's request -> 404",
    (await w.call("GET", `/v1/payments/${big.body.request_id}`, shopKey)).status === 404);
  check("status: unknown id -> 404",
    (await w.call("GET", "/v1/payments/9999", opsKey)).status === 404);
  w.decide(big.body.request_id, true);
  const st2 = await w.call("GET", `/v1/payments/${big.body.request_id}`, opsKey);
  check("status: approved from dashboard -> paid, debited once",
    st2.body.status === "paid" && w.used.ops === 37);
  const bigReplay = await w.call("POST", "/v1/payments", opsKey,
    { amount: 30, idempotency_key: "order-big-1" });
  check("idempotency: approval request retry replays same request",
    bigReplay.body.replayed === true && bigReplay.body.request_id === big.body.request_id);

  // Reject flow.
  const big2 = await w.call("POST", "/v1/payments", opsKey,
    { amount: 12, idempotency_key: "order-big-2" });
  // 12 <= threshold so this pays instantly; use a fresh above-threshold one
  // on research (cap 30) instead for the reject path.
  check("pay: at/below threshold still automatic", big2.body.status === "paid" && w.used.ops === 49);
  const researchKey = w.api.createApiKey(w.session, "research").api_key;
  const big3 = await w.call("POST", "/v1/payments", researchKey,
    { amount: 28, idempotency_key: "order-big-3" });
  check("pay: research above threshold pending",
    big3.body.status === "pending_approval" && w.used.research === 0);
  w.decide(big3.body.request_id, false);
  const st3 = await w.call("GET", `/v1/payments/${big3.body.request_id}`, researchKey);
  check("status: rejected from dashboard -> rejected, never debited",
    st3.body.status === "rejected" && w.used.research === 0);

  // Over cap: shopping cap 10.
  const over = await w.call("POST", "/v1/payments", shopKey,
    { amount: 11, idempotency_key: "order-over" });
  check("pay: over cap -> 422, no debit, blocked in history",
    over.status === 422 && w.used.shopping === 0 &&
    w.session.receipts.some((r) => r.kind === "blocked" && r.agent === "shopping"));
  // Cap-left check accounts for prior spend: ops has 1 left.
  const over2 = await w.call("POST", "/v1/payments", opsKey,
    { amount: 2, idempotency_key: "order-over-2" });
  check("pay: over remaining cap -> 422", over2.status === 422 && w.used.ops === 49);
  const info = await w.call("GET", "/v1/agent", opsKey);
  check("agent: remaining reflects spend", info.body.remaining === 1 && info.body.used === 49);

  // Management is not reachable with an API key.
  check("scope: no cap/threshold/approve endpoint under /v1",
    (await w.call("POST", "/v1/cap", opsKey, { cap: 999 })).status === 404 &&
    (await w.call("POST", "/v1/threshold", opsKey, { threshold: 999 })).status === 404 &&
    (await w.call("POST", "/v1/approve", opsKey, { id: 1 })).status === 404 &&
    (await w.call("POST", "/v1/keys", opsKey, {})).status === 404);
}

// ---- failure mid-payment: retry must not double-pay ----
{
  const w = makeWorld();
  const key = w.api.createApiKey(w.session, "ops").api_key;
  w.failNextPay = true;
  const first = await w.call("POST", "/v1/payments", key,
    { amount: 5, idempotency_key: "order-flaky" });
  check("failure: mid-payment error surfaces, no debit recorded",
    first.status === 502 && w.used.ops === 0);
  const callsBefore = w.payCalls;
  const retry = await w.call("POST", "/v1/payments", key,
    { amount: 5, idempotency_key: "order-flaky" });
  check("failure: same-key retry -> 409, payment not re-attempted",
    retry.status === 409 && w.payCalls === callsBefore);
}

// ---- rate limit ----
{
  const w = makeWorld({ rateLimitPerMinute: 3 });
  const key = w.api.createApiKey(w.session, "ops").api_key;
  const codes = [];
  for (let i = 0; i < 4; i++) codes.push((await w.call("GET", "/v1/agent", key)).status);
  check("rate limit: 4th call in a minute -> 429",
    codes.join(",") === "200,200,200,429", codes.join(","));
  const limited = await w.call("GET", "/v1/agent", key);
  check("rate limit: Retry-After header present", Boolean(limited.headers["Retry-After"]));
  // A different agent's key has its own bucket.
  const other = w.api.createApiKey(w.session, "research").api_key;
  check("rate limit: per-key buckets are independent",
    (await w.call("GET", "/v1/agent", other)).status === 200);
}


// ---- audit fixes: strict amount, definitive-failure key release ----
{
  const w = makeWorld();
  const key = w.api.createApiKey(w.session, "ops").api_key;
  check("audit: amount with >2 decimals -> 400, not rounded",
    (await w.call("POST", "/v1/payments", key,
      { amount: 25.004, idempotency_key: "order-decimals" })).status === 400 &&
    w.used.ops === 0);
  check("audit: amount null/array -> 400",
    (await w.call("POST", "/v1/payments", key,
      { amount: null, idempotency_key: "order-null-1" })).status === 400 &&
    (await w.call("POST", "/v1/payments", key,
      { amount: [5], idempotency_key: "order-arr-01" })).status === 400);

  // Contract rejection in simulation is definitive pre-submit: key freed.
  w.failMode = "rejected";
  const rej = await w.call("POST", "/v1/payments", key,
    { amount: 5, idempotency_key: "order-rejected" });
  check("audit: rejected-by-contract -> 422", rej.status === 422 && w.used.ops === 0);
  const retry = await w.call("POST", "/v1/payments", key,
    { amount: 5, idempotency_key: "order-rejected" });
  check("audit: same key retries after definitive rejection",
    retry.status === 201 && retry.body.status === "paid" && w.used.ops === 5);

  // Pending-limit denial is also definitive pre-submit.
  w.failMode = "pending";
  const pend = await w.call("POST", "/v1/payments", key,
    { amount: 30, idempotency_key: "order-pending" });
  check("audit: pending_limit -> 422 with code",
    pend.status === 422 && pend.body.code === "pending_limit");
  const pendRetry = await w.call("POST", "/v1/payments", key,
    { amount: 30, idempotency_key: "order-pending" });
  check("audit: same key retries after pending_limit",
    pendRetry.status === 201 && pendRetry.body.status === "pending_approval");

  // Replay reflects current request status after dashboard reject/approve.
  w.decide(pendRetry.body.request_id, false);
  const replayRejected = await w.call("POST", "/v1/payments", key,
    { amount: 30, idempotency_key: "order-pending" });
  check("audit: replay after reject reports rejected, not pending",
    replayRejected.body.replayed === true && replayRejected.body.status === "rejected");
}

// ---- audit fixes: persist honesty ----
{
  const w = makeWorld();
  const key = w.api.createApiKey(w.session, "ops").api_key;
  // Initial idempotency record cannot persist -> no payment at all.
  w.persistFails = true;
  const blocked = await w.call("POST", "/v1/payments", key,
    { amount: 5, idempotency_key: "order-persist" });
  check("audit: persist failure before payment -> 500, nothing paid",
    blocked.status === 500 && blocked.body.code === "persist_failed" &&
    w.payCalls === 0 && w.used.ops === 0);
  w.persistFails = false;
  const ok = await w.call("POST", "/v1/payments", key,
    { amount: 5, idempotency_key: "order-persist" });
  check("audit: same key works once persist recovers",
    ok.status === 201 && w.used.ops === 5);

  // GET must not persist (lastUsedAt is in-memory only).
  const before = w.persistCount;
  await w.call("GET", "/v1/agent", key);
  check("audit: GET /v1/agent does not persist", w.persistCount === before);

  // Key create with failing persist: no key issued, old key still valid.
  w.persistFails = true;
  let createThrew = false;
  try { w.api.createApiKey(w.session, "ops"); } catch (e) {
    createThrew = e.status === 500 && e.code === "persist_failed";
  }
  w.persistFails = false;
  check("audit: create key persist failure -> 500, old key intact",
    createThrew && (await w.call("GET", "/v1/agent", key)).status === 200);

  // Revoke with failing persist: honest 500, key dead in memory, retry flushes.
  w.persistFails = true;
  let revokeThrew = false;
  try { w.api.revokeApiKey(w.session, "ops"); } catch (e) {
    revokeThrew = e.status === 500 && e.code === "persist_failed";
  }
  check("audit: revoke persist failure -> 500 but key dead now",
    revokeThrew && (await w.call("GET", "/v1/agent", key)).status === 401);
  w.persistFails = false;
  check("audit: revoke retry persists cleanly",
    w.api.revokeApiKey(w.session, "ops").revoked === false);
}

// ---- audit fixes: idempotency TTL/quota, incomplete never pruned ----
{
  const w = makeWorld();
  const key = w.api.createApiKey(w.session, "ops").api_key;
  const now = Date.now();
  for (let i = 0; i < 505; i++) {
    w.session.idempotency[`ops:seed-${i}`] = {
      amount: 1, result: { status: "paid" }, createdAt: now - 1000 - i };
  }
  w.session.idempotency["ops:seed-old"] = {
    amount: 1, result: { status: "paid" }, createdAt: now - 8 * 24 * 3600_000 };
  w.session.idempotency["ops:seed-incomplete"] = {
    amount: 1, result: null, createdAt: now - 30 * 24 * 3600_000 };
  w.session.idempotency["research:seed-keep"] = {
    amount: 1, result: { status: "paid" }, createdAt: now - 1000 };
  const r = await w.call("POST", "/v1/payments", key,
    { amount: 2, idempotency_key: "order-quota-1" });
  const opsCompleted = Object.entries(w.session.idempotency)
    .filter(([k, v]) => k.startsWith("ops:") && v.result).length;
  check("audit: per-agent quota 500 completed, TTL pruned",
    r.status === 201 && opsCompleted <= 500 &&
    !("ops:seed-old" in w.session.idempotency));
  check("audit: incomplete record never pruned, other agent untouched",
    "ops:seed-incomplete" in w.session.idempotency &&
    "research:seed-keep" in w.session.idempotency);
}

// ---- audit fixes: auth index, session removal, revoke mid-flight, IP limit ----
{
  const w = makeWorld();
  const key = w.api.createApiKey(w.session, "ops").api_key;
  check("audit: key works before session removal",
    (await w.call("GET", "/v1/agent", key)).status === 200);
  w.sessionsMap.delete(w.session.id);
  check("audit: removed session -> 401 even with valid key",
    (await w.call("GET", "/v1/agent", key)).status === 401);
}
{
  let w;
  w = makeWorld({ onCheckPayable: () => w.api.revokeApiKey(w.session, "ops") });
  const key = w.api.createApiKey(w.session, "ops").api_key;
  const r = await w.call("POST", "/v1/payments", key,
    { amount: 5, idempotency_key: "order-revoke-mid" });
  check("audit: revoke during pre-checks cancels payment before submit",
    r.status === 401 && w.payCalls === 0 && w.used.ops === 0);
}
{
  const w = makeWorld({ ipRateLimitPerMinute: 3 });
  const k1 = w.api.createApiKey(w.session, "ops").api_key;
  const k2 = w.api.createApiKey(w.session, "research").api_key;
  const codes = [];
  codes.push((await w.call("GET", "/v1/agent", k1)).status);
  codes.push((await w.call("GET", "/v1/agent", k2)).status);
  codes.push((await w.call("GET", "/v1/agent", "ac_test_wrongwrongwrong")).status);
  codes.push((await w.call("GET", "/v1/agent", k1)).status);
  check("audit: per-IP limit applies across keys and failed auth",
    codes.join(",") === "200,200,401,429", codes.join(","));
  check("audit: different IP unaffected",
    (await w.call("GET", "/v1/agent", k1, null, "198.51.100.9")).status === 200);
}

// ---- audit fixes: generic internal errors ----
{
  const w = makeWorld();
  const key = w.api.createApiKey(w.session, "ops").api_key;
  // Corrupt the session so agentInfo throws an internal error with detail.
  w.session.agents.ops = null;
  const r = await w.call("GET", "/v1/agent", key);
  check("audit: internal error is generic, no detail leaked",
    r.status === 500 && r.body.error === "internal error");
}

// ---- static wiring in server.mjs / app.html ----
check("wiring: server mounts /v1 via agentApi.handle",
  /url\.pathname\.startsWith\("\/v1\/"\)/.test(server) && /agentApi\.handle/.test(server));
check("wiring: key create/revoke are dashboard session routes",
  /"\/api\/keys"/.test(server) && /"\/api\/keys\/revoke"/.test(server) &&
  /createApiKey\(s, input\.agent\)/.test(server));
check("wiring: logout revokes all API keys",
  /revokeAllApiKeys\(s\)/.test(server));
check("wiring: key hashes + idempotency persist in encrypted store",
  /apiKeys: s\.apiKeys/.test(server) && /idempotency: s\.idempotency/.test(server));
check("wiring: state exposes key metadata only",
  /apiKeys: agentApi\.apiKeyMetadata\(session\)/.test(server));
check("wiring: recipient defaults to demo merchant, allowlist enforced server-side",
  /merchant: MERCHANT/.test(server) && /assertRecipientAllowed/.test(server) &&
  /recipient_not_allowlisted/.test(server));
check("ui: Settings has API key panel with create/revoke",
  /Agent API keys/.test(html) && /createApiKey\(/.test(html) && /revokeApiKey\(/.test(html));
check("ui: shown-once key handling present",
  /apiKeyOnce/.test(html) && /will not be shown again/.test(html));
check("ui: allowlist panel + honest server-side enforcement wording",
  /Recipient allowlist/.test(html) && /not on-chain/.test(html) &&
  /Only you can change this list/.test(html));

// ---- allowlist recipients via API ----
{
  const w = makeWorld();
  const key = w.api.createApiKey(w.session, "research").api_key;
  const other = "G" + "A".repeat(55);
  const denied = await w.call("POST", "/v1/payments", key,
    { amount: 1, idempotency_key: "allow-deny-1", recipient: other });
  check("allowlist: non-allowlisted recipient rejected 403 before payment",
    denied.status === 403 && denied.body.code === "recipient_not_allowlisted",
    JSON.stringify(denied));
  w.session.allowlist.push(other);
  const ok = await w.call("POST", "/v1/payments", key,
    { amount: 1, idempotency_key: "allow-deny-1", recipient: other });
  check("allowlist: same key retry pays allowlisted recipient (denial freed key)",
    ok.status === 201 && ok.body.recipient === other &&
    ok.body.recipient_kind === "allowlisted", JSON.stringify(ok));
  const conflict = await w.call("POST", "/v1/payments", key,
    { amount: 1, idempotency_key: "allow-deny-1" });
  check("allowlist: idempotency conflict on different recipient",
    conflict.status === 409 && conflict.body.code === "idempotency_conflict");
  const info = await w.call("GET", "/v1/agent", key);
  check("allowlist: agent info lists allowlisted recipients, no management route",
    info.body.allowlisted_recipients.includes(other) &&
    (await w.call("POST", "/v1/allowlist", key, { recipient: other })).status === 404);
}

// ---- pre-payment simulation (read-only, no state change) ----
{
  const w = makeWorld();
  const key = w.api.createApiKey(w.session, "ops").api_key;
  const auto = await w.call("POST", "/v1/simulate", key, { amount: 5 });
  check("simulate: small amount routes automatic, cap math shown",
    auto.status === 200 && auto.body.ok === true && auto.body.route === "automatic" &&
    auto.body.remaining_cap === 50 && auto.body.remaining_cap_after === 45 &&
    auto.body.transaction_created === false);
  const appr = await w.call("POST", "/v1/simulate", key, { amount: 30 });
  check("simulate: above threshold routes approval",
    appr.body.ok === true && appr.body.route === "approval");
  const denied = await w.call("POST", "/v1/simulate", key,
    { amount: 5, recipient: "GNOTALLOWLISTED" });
  check("simulate: non-allowlisted recipient rejected with reason",
    denied.body.ok === false && denied.body.route === "rejected" &&
    denied.body.recipient_allowed === false && denied.body.reasons.length === 1);
  const over = await w.call("POST", "/v1/simulate", key, { amount: 60 });
  check("simulate: over cap rejected", over.body.ok === false &&
    over.body.reasons.some((r) => /cap/.test(r)));
  check("simulate: no payment, no receipt, no used change",
    w.payCalls === 0 && w.session.receipts.length === 0 && w.used.ops === 0);
  check("simulate: unknown field + unauth refused",
    (await w.call("POST", "/v1/simulate", key, { amount: 5, cap: 999 })).status === 400 &&
    (await w.call("POST", "/v1/simulate", null, { amount: 5 })).status === 401);
}

// ---- per-recipient limit via API (human-set, agent cannot change) ----
{
  const w = makeWorld();
  const key = w.api.createApiKey(w.session, "ops").api_key;
  const other = "GALLOWLISTEDRECIPIENT";
  w.session.allowlist.push(other);
  w.session.recipientLimits = { [other]: 6 };
  const ok = await w.call("POST", "/v1/payments", key,
    { amount: 5, idempotency_key: "rlimit-ok-1", recipient: other });
  check("recipient-limit: payment within limit pays",
    ok.status === 201 && ok.body.status === "paid");
  const over = await w.call("POST", "/v1/payments", key,
    { amount: 2, idempotency_key: "rlimit-over-1", recipient: other });
  check("recipient-limit: payment past limit rejected 403 before payment",
    over.status === 403 && over.body.code === "recipient_limit_exceeded" &&
    w.used.ops === 5);
  const sim = await w.call("POST", "/v1/simulate", key,
    { amount: 2, recipient: other });
  check("recipient-limit: simulation shows limit rejection",
    sim.body.ok === false && sim.body.reasons.some((r) => /per-recipient/.test(r)));
  check("recipient-limit: agent cannot set limit via API",
    (await w.call("POST", "/v1/payments", key,
      { amount: 1, idempotency_key: "rlimit-x-1", recipient_limit: 999 })).status === 400 &&
    (await w.call("POST", "/v1/recipient-limits", key,
      { recipient: other, limit: 999 })).status === 404 &&
    w.session.recipientLimits[other] === 6);
  const info = await w.call("GET", "/v1/agent", key);
  check("recipient-limit: agent info exposes limits read-only",
    info.body.recipient_limits[other] === 6);
}

// ---- schedules are human-only: no agent route ----
{
  const w = makeWorld();
  const key = w.api.createApiKey(w.session, "ops").api_key;
  check("schedule: agent API has no schedule creation route",
    (await w.call("POST", "/v1/schedules", key,
      { amount: 5, intervalHours: 24 })).status === 404 &&
    (await w.call("POST", "/v1/payments", key,
      { amount: 5, idempotency_key: "sched-x-1", intervalHours: 24 })).status === 400);
}

// ---- MCP wrapper over the same API ----
{
  const { createMcpHandler, MCP_TOOLS } = await import("./mcp.mjs");
  check("mcp: exactly three tools, no management tool",
    MCP_TOOLS.map((t) => t.name).join(",") ===
      "request_payment,check_cap,check_approval_status");
  const calls = [];
  const mcp = createMcpHandler({ apiUrl: "http://local.test", apiKey: "test-key",
    fetchImpl: async (url, opts) => {
      calls.push({ url, method: opts.method, auth: opts.headers.Authorization,
        body: opts.body ? JSON.parse(opts.body) : null });
      return { ok: true, status: 200,
        json: async () => ({ status: "paid", remaining: 42 }) };
    } });
  const list = await mcp.handle({ jsonrpc: "2.0", id: 1, method: "tools/list" });
  check("mcp: tools/list returns the three tools", list.result.tools.length === 3);
  const pay = await mcp.handle({ jsonrpc: "2.0", id: 2, method: "tools/call",
    params: { name: "request_payment",
      arguments: { amount: 2, idempotency_key: "mcp-test-1" } } });
  check("mcp: request_payment maps to POST /v1/payments with agent key",
    calls[0].url === "http://local.test/v1/payments" && calls[0].method === "POST" &&
    calls[0].auth === "Bearer test-key" && calls[0].body.amount === 2 &&
    pay.result.structuredContent.status === "paid");
  await mcp.handle({ jsonrpc: "2.0", id: 3, method: "tools/call",
    params: { name: "check_cap", arguments: {} } });
  await mcp.handle({ jsonrpc: "2.0", id: 4, method: "tools/call",
    params: { name: "check_approval_status", arguments: { request_id: 7 } } });
  check("mcp: check_cap + status map to GET endpoints",
    calls[1].url.endsWith("/v1/agent") && calls[2].url.endsWith("/v1/payments/7"));
  const denied = await mcp.handle({ jsonrpc: "2.0", id: 5, method: "tools/call",
    params: { name: "approve_payment", arguments: {} } });
  check("mcp: management tool refused", denied.result.isError === true);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
