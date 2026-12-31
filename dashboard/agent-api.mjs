// AgentCard external agent API (narrow v1, testnet).
//
// An external agent owned by the user USES the pool through three
// endpoints; the human owner MANAGES the pool in the dashboard. This
// module deliberately exposes no way to raise a cap, change the approval
// threshold, approve/reject, or create/revoke keys — those stay
// dashboard-only (session cookie), never reachable with an API key.
//
// Recipient: demo merchant by default, or an address on the human-managed
// allowlist (Settings, dashboard session only). The agent/API cannot add
// to the allowlist; a non-allowlisted recipient is rejected server-side
// before any transaction. Enforcement is server-side in this testnet
// demo, not on-chain.
//
// Logic is dependency-injected (customPay / checkPayable / spending /
// getRequest from server.mjs) so the whole surface is unit-testable
// without touching the chain, and the proven demo flow is untouched.
import crypto from "node:crypto";

export const AGENT_KEYS = ["research", "shopping", "ops"];
const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9._-]{8,128}$/;
const REQUEST_STATUS = {
  0: "pending_approval",
  1: "approved",
  2: "rejected",
  3: "paid",
};
// Idempotency records: completed records live 7 days and at most 500 per
// agent (oldest completed pruned first). A record with no result yet —
// a payment that may already be on-chain — is NEVER pruned, so a retry
// can never double-pay just because the record aged out.
export const IDEMPOTENCY_TTL_MS = 7 * 24 * 3600_000;
export const IDEMPOTENCY_MAX_PER_AGENT = 500;
// Error codes from the pool layer that are definitively pre-submit: no
// transaction was sent, so the idempotency key is freed for a retry.
const DEFINITIVE_CODES = new Set([
  "pending_limit", "pending_reserve", "pending_check_failed",
  "cap_or_balance", "invalid_amount", "unknown_agent", "rejected_by_contract",
  "recipient_not_allowlisted", "invalid_recipient", "recipient_limit_exceeded",
]);

export class ApiError extends Error {
  constructor(status, code, message, headers = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.headers = headers;
  }
}

export const hashApiKey = (key) =>
  crypto.createHash("sha256").update(String(key), "utf8").digest("hex");

const round2 = (n) => Math.round(n * 100) / 100;

export function createAgentApi({
  sessions,
  enqueue,
  customPay,
  checkPayable,
  spending,
  simulatePayment = null,
  getRequest,
  merchant,
  agentName,
  persist = () => {},
  rateLimitPerMinute = 30,
  ipRateLimitPerMinute = 120,
  now = () => Date.now(),
}) {
  // persist() contract: returns false (or throws) on failure; anything
  // else (including undefined from simple callers) counts as success.
  function tryPersist() {
    try { return persist() !== false; }
    catch (e) {
      console.error("agent-api persist failed:", String(e.message || e).slice(0, 200));
      return false;
    }
  }

  // Per-key and per-IP sliding-window rate limits. The per-IP bucket is
  // checked BEFORE authentication so unauthenticated floods are shed
  // without scanning/indexing work per request.
  const hits = new Map(); // bucket -> [timestamps]
  function rateLimited(bucket, limit = rateLimitPerMinute) {
    const t = now();
    if (hits.size > 5000) {
      for (const [k, list] of hits) {
        if (!list.length || t - list[list.length - 1] >= 60_000) hits.delete(k);
      }
    }
    const list = (hits.get(bucket) || []).filter((at) => t - at < 60_000);
    if (list.length >= limit) {
      hits.set(bucket, list);
      return Math.max(1, Math.ceil((list[0] + 60_000 - t) / 1000));
    }
    list.push(t);
    hits.set(bucket, list);
    return 0;
  }

  function ensureStores(session) {
    session.apiKeys = session.apiKeys || {};
    session.idempotency = session.idempotency || {};
  }

  // ---- auth index: hash -> {session, agentKey} ----
  // Rebuilt lazily when keys change (create/revoke/logout mark it dirty)
  // or the session set size changes (expiry sweep, provisioning).
  let authIndex = new Map();
  let indexDirty = true;
  let indexedSessionCount = -1;
  function rebuildIndex() {
    authIndex = new Map();
    for (const session of sessions.values()) {
      if (!session.ready || !session.apiKeys) continue;
      for (const agentKey of AGENT_KEYS) {
        const rec = session.apiKeys[agentKey];
        if (rec?.hash) authIndex.set(rec.hash, { session, agentKey, keyHash: rec.hash });
      }
    }
    indexedSessionCount = sessions.size;
    indexDirty = false;
  }

  // ---- dashboard-side key management (human, session cookie) ----
  function createApiKey(session, agentKey) {
    if (!AGENT_KEYS.includes(agentKey) || !session.agents?.[agentKey]) {
      throw new ApiError(400, "unknown_agent", "unknown agent");
    }
    ensureStores(session);
    const key = "ac_test_" + crypto.randomBytes(32).toString("base64url");
    const previous = session.apiKeys[agentKey];
    // One key per agent: creating a new one revokes the previous.
    session.apiKeys[agentKey] = {
      hash: hashApiKey(key),
      createdAt: now(),
      lastUsedAt: null,
    };
    indexDirty = true;
    if (!tryPersist()) {
      // Do not hand out a key that would vanish (and resurrect the old
      // one) on restart: roll back to the previous record.
      if (previous) session.apiKeys[agentKey] = previous;
      else delete session.apiKeys[agentKey];
      indexDirty = true;
      throw new ApiError(500, "persist_failed",
        "API key could not be saved persistently — no new key was issued; please retry");
    }
    return { agent: agentKey, api_key: key, created_at: session.apiKeys[agentKey].createdAt };
  }

  function revokeApiKey(session, agentKey) {
    if (!AGENT_KEYS.includes(agentKey)) {
      throw new ApiError(400, "unknown_agent", "unknown agent");
    }
    ensureStores(session);
    const existed = Boolean(session.apiKeys[agentKey]);
    delete session.apiKeys[agentKey];
    indexDirty = true;
    // Always attempt persist (even if already gone in memory) so a retry
    // after a failed persist can still flush the deletion to disk.
    if (!tryPersist()) {
      throw new ApiError(500, "persist_failed",
        "API key removed on this server, but persistent removal failed — " +
        "it could reappear after a restart; please retry revoke or log out");
    }
    return { agent: agentKey, revoked: existed };
  }

  function revokeAllApiKeys(session) {
    ensureStores(session);
    session.apiKeys = {};
    session.idempotency = {};
    indexDirty = true;
  }

  // Metadata only — hashes never leave the server.
  function apiKeyMetadata(session) {
    ensureStores(session);
    return Object.fromEntries(AGENT_KEYS.map((k) => {
      const rec = session.apiKeys[k];
      return [k, rec
        ? { exists: true, createdAt: rec.createdAt, lastUsedAt: rec.lastUsedAt }
        : { exists: false, createdAt: null, lastUsedAt: null }];
    }));
  }

  // ---- external authentication ----
  function authenticate(authorization) {
    const m = /^Bearer\s+(\S+)$/i.exec(String(authorization || ""));
    if (!m) return null;
    if (indexDirty || indexedSessionCount !== sessions.size) rebuildIndex();
    const presentedHash = hashApiKey(m[1]);
    const hit = authIndex.get(presentedHash);
    if (!hit) return null;
    const presented = Buffer.from(presentedHash, "hex");
    const stored = Buffer.from(hit.keyHash, "hex");
    if (stored.length !== presented.length ||
        !crypto.timingSafeEqual(stored, presented)) return null;
    // The session may have been removed (logout/expiry) after indexing.
    if (sessions.get(hit.session.id) !== hit.session || !hit.session.ready) return null;
    if (hit.session.apiKeys?.[hit.agentKey]?.hash !== hit.keyHash) return null;
    return hit;
  }

  // Revalidated right before the on-chain submit (not just at enqueue
  // time): a revoke/logout that lands while this payment waited in the
  // queue or in pre-checks must stop it. A transaction already sent
  // on-chain cannot be cancelled — that window is documented in
  // server.mjs; everything still queued is cancelled here.
  function stillValid(auth) {
    return sessions.get(auth.session.id) === auth.session &&
      auth.session.ready === true &&
      auth.session.apiKeys?.[auth.agentKey]?.hash === auth.keyHash;
  }

  // Prune completed records past TTL / over the per-agent quota.
  // Incomplete records (result === null) are never pruned.
  function pruneIdempotency(session, agentKey) {
    const t = now();
    const prefix = agentKey + ":";
    const mine = Object.entries(session.idempotency)
      .filter(([k]) => k.startsWith(prefix));
    for (const [k, v] of mine) {
      if (v.result && t - (v.createdAt || 0) > IDEMPOTENCY_TTL_MS) {
        delete session.idempotency[k];
      }
    }
    const completed = Object.entries(session.idempotency)
      .filter(([k, v]) => k.startsWith(prefix) && v.result)
      .sort((a, b) => (a[1].createdAt || 0) - (b[1].createdAt || 0));
    for (const [k] of completed.slice(0, Math.max(0, completed.length - IDEMPOTENCY_MAX_PER_AGENT))) {
      delete session.idempotency[k];
    }
  }

  // ---- endpoint handlers ----
  async function pay(auth, body) {
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new ApiError(400, "invalid_body", "JSON body required");
    }
    for (const field of Object.keys(body)) {
      if (!["amount", "idempotency_key", "recipient"].includes(field)) {
        throw new ApiError(400, "unknown_field",
          `unknown field "${field}": allowed fields are amount, ` +
          "idempotency_key and recipient (demo merchant by default, or an " +
          "address on the human-managed allowlist)");
      }
    }
    const amount = typeof body.amount === "number" ? body.amount : NaN;
    if (!Number.isFinite(amount) || amount < 0.01 || amount > 1000) {
      throw new ApiError(400, "invalid_amount", "amount must be between 0.01 and 1000 USDC");
    }
    if (Math.abs(amount * 100 - Math.round(amount * 100)) > 1e-9) {
      throw new ApiError(400, "invalid_amount",
        "amount must have at most 2 decimal places");
    }
    const amt = round2(amount);
    const recipient = body.recipient === undefined ? merchant : body.recipient;
    if (typeof recipient !== "string" || !recipient) {
      throw new ApiError(400, "invalid_recipient", "recipient must be an address string");
    }
    const idemKey = body.idempotency_key;
    if (typeof idemKey !== "string" || !IDEMPOTENCY_KEY_RE.test(idemKey)) {
      throw new ApiError(400, "invalid_idempotency_key",
        "idempotency_key is required (8-128 chars: letters, digits, . _ -)");
    }

    // Serialized with every other pool write, so the idempotency check
    // and the payment cannot race a concurrent retry.
    return enqueue(async () => {
      const { session, agentKey } = auth;
      if (!stillValid(auth)) {
        throw new ApiError(401, "unauthorized", "API key revoked");
      }
      ensureStores(session);
      pruneIdempotency(session, agentKey);
      const storeKey = `${agentKey}:${idemKey}`;
      const prior = session.idempotency[storeKey];
      if (prior) {
        if (prior.amount !== amt || (prior.recipient || merchant) !== recipient) {
          throw new ApiError(409, "idempotency_conflict",
            "idempotency_key already used with a different amount or recipient");
        }
        if (prior.result) {
          const replay = { ...prior.result, replayed: true };
          // Reflect the request's CURRENT status: an approval request
          // may since have been rejected or paid from the dashboard.
          if (replay.request_id != null &&
              (replay.status === "pending_approval" || replay.status === "approved")) {
            try {
              const r = await getRequest(session, replay.request_id);
              const current = REQUEST_STATUS[Number(r.status)];
              if (current && current !== replay.status) {
                replay.status = current;
                prior.result = { ...prior.result, status: current };
                if (!tryPersist()) {
                  console.error("idempotency status update persist failed (replay still served)");
                }
              }
            } catch {
              replay.status_stale = true;
            }
          }
          return replay;
        }
        // A previous attempt started but never recorded a result (crash
        // mid-payment). Refuse rather than risk paying twice.
        throw new ApiError(409, "idempotency_in_progress",
          "a payment with this idempotency_key may already be in flight; " +
          "check history before retrying with a new key");
      }
      session.idempotency[storeKey] = { amount: amt, recipient, result: null, createdAt: now() };
      if (!tryPersist()) {
        // Never pay without a durable in-progress record: after a crash
        // a retry could otherwise pay twice.
        delete session.idempotency[storeKey];
        throw new ApiError(500, "persist_failed",
          "payment could not be recorded persistently — nothing was paid; please retry");
      }
      try {
        await checkPayable(session, agentKey, amt);
      } catch (e) {
        delete session.idempotency[storeKey];
        const name = agentName(session, agentKey, session.agents[agentKey].name);
        session.receipts.push({
          title: `Blocked: ${name} tried to pay ${amt} USDC via API`,
          amount: amt, hash: null, kind: "blocked", at: now(), agent: agentKey,
          agentName: name,
        });
        if (!tryPersist()) console.error("blocked receipt persist failed");
        throw new ApiError(422, "cap_or_balance", String(e.message || e));
      }
      // Last-moment revalidation: revoke/logout during the pre-checks
      // above cancels this payment before anything is submitted.
      if (!stillValid(auth)) {
        delete session.idempotency[storeKey];
        tryPersist();
        throw new ApiError(401, "unauthorized", "API key revoked");
      }
      let r;
      try {
        r = await customPay(session, agentKey, amt, recipient);
      } catch (e) {
        const msg = String(e.message || e);
        const rejected = /rejected by contract/.test(msg);
        const definitive = e.definitive === true || rejected ||
          DEFINITIVE_CODES.has(e.code);
        if (definitive) {
          // Definitively pre-submit (cap/pending/simulation rejection):
          // nothing was sent, so free the key for a corrected retry.
          delete session.idempotency[storeKey];
          if (!tryPersist()) console.error("idempotency release persist failed");
          throw new ApiError(e.status && e.status < 500 ? e.status : 422,
            e.code || (rejected ? "rejected_by_contract" : "cap_or_balance"),
            msg.slice(0, 300));
        }
        // Ambiguous failure after submit: keep the in-progress record.
        // The chain may have accepted the payment even though we saw an
        // error; a retry with the same key gets 409, never a second pay.
        if (!tryPersist()) console.error("in-progress record persist failed after ambiguous payment error");
        console.error("api payment failed (ambiguous):", msg.slice(0, 300));
        throw new ApiError(502, "payment_failed",
          "payment failed and may or may not have been submitted — " +
          "check history before retrying with a new idempotency_key");
      }
      const name = agentName(session, agentKey, session.agents[agentKey].name);
      const result = r.routed === "approval"
        ? {
            status: "pending_approval",
            request_id: r.id,
            amount: amt,
            agent: agentKey,
            agent_name: name,
            tx_hash: r.hash,
            recipient,
            recipient_kind: recipient === merchant ? "demo_merchant" : "allowlisted",
            idempotency_key: idemKey,
            replayed: false,
          }
        : {
            status: "paid",
            amount: amt,
            agent: agentKey,
            agent_name: name,
            tx_hash: r.hash,
            recipient,
            recipient_kind: recipient === merchant ? "demo_merchant" : "allowlisted",
            idempotency_key: idemKey,
            replayed: false,
          };
      session.idempotency[storeKey] = { amount: amt, recipient, result, createdAt: now() };
      pruneIdempotency(session, agentKey);
      if (!tryPersist()) {
        // The payment IS on-chain; report it truthfully with a warning
        // instead of claiming total failure.
        console.error("payment succeeded on-chain but persist failed");
        return { ...result, persist_warning:
          "payment completed on-chain but could not be persisted; " +
          "a retry with the same idempotency_key after a restart may not replay" };
      }
      return result;
    });
  }

  // Read-only pre-payment simulation: no idempotency key, no transaction,
  // no state change. Same validation as pay, minus the payment itself.
  async function simulate(auth, body) {
    if (!simulatePayment) {
      throw new ApiError(501, "simulation_unavailable", "simulation is not available");
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new ApiError(400, "invalid_body", "JSON body required");
    }
    for (const field of Object.keys(body)) {
      if (!["amount", "recipient"].includes(field)) {
        throw new ApiError(400, "unknown_field",
          `unknown field "${field}": allowed fields are amount and recipient`);
      }
    }
    const amount = typeof body.amount === "number" ? body.amount : NaN;
    if (!Number.isFinite(amount) || amount < 0.01 || amount > 1000 ||
        Math.abs(amount * 100 - Math.round(amount * 100)) > 1e-9) {
      throw new ApiError(400, "invalid_amount",
        "amount must be between 0.01 and 1000 USDC with at most 2 decimal places");
    }
    const recipient = body.recipient === undefined ? merchant : body.recipient;
    if (typeof recipient !== "string" || !recipient) {
      throw new ApiError(400, "invalid_recipient", "recipient must be an address string");
    }
    return simulatePayment(auth.session, auth.agentKey, round2(amount), recipient);
  }

  async function agentInfo(auth) {
    const { session, agentKey } = auth;
    const a = session.agents[agentKey];
    const sp = await spending(session.wallet, a.rule);
    return {
      agent: agentKey,
      agent_name: agentName(session, agentKey, a.name),
      cap: round2(sp.cap),
      used: round2(sp.used),
      remaining: round2(Math.max(sp.cap - sp.used, 0)),
      approval_threshold: session.thresholdByAgent?.[agentKey] ?? session.threshold ?? 25,
      recipient: merchant,
      recipient_kind: "demo_merchant",
      allowlisted_recipients: Array.isArray(session.allowlist) ? session.allowlist : [],
      recipient_limits: session.recipientLimits || {},
    };
  }

  async function paymentStatus(auth, idRaw) {
    const { session, agentKey } = auth;
    const id = Number(idRaw);
    const meta = (session.requestMeta || {})[id];
    // Another agent's request is indistinguishable from a missing one.
    if (!Number.isInteger(id) || id < 0 ||
        !session.requestIds?.includes(id) || !meta || meta.agent !== agentKey) {
      throw new ApiError(404, "not_found", "payment request not found");
    }
    const r = await getRequest(session, id);
    return {
      request_id: id,
      status: REQUEST_STATUS[Number(r.status)] || "unknown",
      amount: round2(r.amount),
      agent: agentKey,
      recipient: meta.recipient || merchant,
      recipient_kind: (meta.recipient || merchant) === merchant ? "demo_merchant" : "allowlisted",
    };
  }

  // Returns { status, body, headers } — server.mjs owns the socket.
  async function handle(method, pathname, headers = {}, body = null, ip = "?") {
    try {
      const isPay = method === "POST" && pathname === "/v1/payments";
      const isSimulate = method === "POST" && pathname === "/v1/simulate";
      const isAgent = method === "GET" && pathname === "/v1/agent";
      const statusMatch = method === "GET" &&
        /^\/v1\/payments\/(\d+)$/.exec(pathname);
      if (!isPay && !isSimulate && !isAgent && !statusMatch) {
        throw new ApiError(404, "not_found", "not found");
      }
      // Per-IP limit first, before any auth work.
      const ipRetry = rateLimited(`ip:${ip}`, ipRateLimitPerMinute);
      if (ipRetry) {
        throw new ApiError(429, "rate_limited", "too many requests",
          { "Retry-After": String(ipRetry) });
      }
      const auth = authenticate(headers.authorization);
      if (!auth) {
        throw new ApiError(401, "unauthorized", "missing or invalid API key");
      }
      const retry = rateLimited(`key:${auth.keyHash}`);
      if (retry) {
        throw new ApiError(429, "rate_limited", "rate limit exceeded for this API key",
          { "Retry-After": String(retry) });
      }
      // lastUsedAt is in-memory only; it rides along on the next real
      // mutation's persist instead of writing the store on every GET.
      auth.session.apiKeys[auth.agentKey].lastUsedAt = now();
      const result = isPay ? await pay(auth, body)
        : isSimulate ? await simulate(auth, body)
        : isAgent ? await agentInfo(auth)
        : await paymentStatus(auth, statusMatch[1]);
      return { status: isPay && !result.replayed ? 201 : 200, body: result, headers: {} };
    } catch (e) {
      if (e instanceof ApiError) {
        return {
          status: e.status,
          body: { error: e.message, code: e.code },
          headers: e.headers || {},
        };
      }
      console.error("agent-api internal error:", String(e.stack || e.message || e).slice(0, 500));
      return {
        status: 500,
        body: { error: "internal error", code: "internal" },
        headers: {},
      };
    }
  }

  return { createApiKey, revokeApiKey, revokeAllApiKeys, apiKeyMetadata, handle };
}
