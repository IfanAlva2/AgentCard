// AgentCard dashboard checks — Iris review package (17 Dec 2026).
// Static checks over app.html/server.mjs + unit checks over the pure
// history-grouping logic extracted from app.html. Run: node test.mjs
import fs from "node:fs";
import os from "node:os";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const html = fs.readFileSync(path.join(DIR, "app.html"), "utf8");
const server = fs.readFileSync(path.join(DIR, "server.mjs"), "utf8");

let pass = 0, fail = 0;
function check(name, cond) {
  if (cond) { pass++; } else { fail++; console.log("FAIL:", name); }
}

// ---- a. static landing subheadline + loading hint (before any JS) ----
const staticRoot = html.split('<div id="root">')[1].split("</div></div>")[0];
check("a: static landing mentions per-agent cap", /cap/i.test(staticRoot));
check("a: static landing mentions approval above threshold", /approval/i.test(staticRoot));
check("a: static loading hint says demo account + 3 agents prepared",
  /demo account/i.test(staticRoot) && /3 agents|three agents/i.test(staticRoot));
check("a: provisioning modal explains what is prepared",
  /demo account/i.test(html.split('id="provisioning"')[1].split("</div>")[0]) &&
  /3 agents|three agents/i.test(html.split('id="provisioning"')[1].split("</div>")[0]));

// ---- e. aligned defaults ----
const capOf = (key) => {
  const m = new RegExp(key + ": \\{[^}]*cap: (\\d+)").exec(server);
  return m ? Number(m[1]) : null;
};
const fund = Number(/FUND_USDC = (\d+)/.exec(server)[1]);
const threshold = Number(/THRESHOLD_USDC = (\d+)/.exec(server)[1]);
const demoReq = Number(/DEMO_REQUEST_USDC = (\d+)/.exec(server)[1]);
check("e: Ops cap does not exceed treasury", capOf("ops") !== null && capOf("ops") <= fund);
check("e: Ops cap still covers the 30 USDC demo request", capOf("ops") >= demoReq);
check("e: Research cap within treasury", capOf("research") <= fund);
check("e: Shopping cap within treasury", capOf("shopping") <= fund);
check("e: constructor Ops cap matches session Ops cap",
  new RegExp("stroops\\(" + capOf("ops") + "\\)").test(server));
check("e: example state caps match defaults",
  new RegExp('key: "ops", name: "Ops Agent", used: \\d+, cap: ' + capOf("ops")).test(server) &&
  new RegExp('key: "shopping", name: "Shopping Agent", used: \\d+, cap: ' + capOf("shopping")).test(server));

// ---- d. one term (cap) + consistent agent badges ----
const visible = html.replace(/<meta name="description"[^>]*>/, "");
check("d: no 'budget' wording left in the UI", !/budget/i.test(visible));
check("d: server provisioning step says cap, not budget", !/budget/i.test(server));
check("d: badge is threshold-based for every agent (auto-only vs approval)",
  /AUTO-ONLY/.test(html) && /APPROVAL &gt;/.test(html) && !/ALMOST AT CAP/.test(html));

// ---- c. merchant context in approval modal + queue ----
check("c: state exposes merchant address", /merchant:/.test(server));
check("c: approval modal names the merchant with address",
  /state\.merchant/.test(html) && /demo merchant/i.test(html));
check("c: receipts record requestId for grouping", /requestId/.test(server));

// ---- b. history grouping (pure logic extracted from app.html) ----
const start = html.indexOf("/* GROUPING-START */");
const end = html.indexOf("/* GROUPING-END */");
check("b: grouping logic present", start >= 0 && end > start);
let groupReceipts = null, groupMatches = null;
if (start >= 0 && end > start) {
  const code = html.slice(start, end);
  ({ groupReceipts, groupMatches } = new Function(
    code + "; return { groupReceipts, groupMatches };")());
}
if (groupReceipts) {
  const t = 1_000_000;
  // Legacy receipts (no requestId), newest first as the server sends them:
  // one approved payment = request + approved + paid.
  const legacy = [
    { kind: "paid", amount: 30, title: "Ops Agent paid", hash: "p1", at: t + 3000 },
    { kind: "approved", amount: 30, title: "Request approved by you", hash: "a1", at: t + 2000 },
    { kind: "request", amount: 30, title: "Ops Agent requested approval (#7)", hash: "r1", at: t + 1000 },
    { kind: "paid", amount: 5, title: "Research Agent paid", hash: "p2", at: t + 500 },
    { kind: "fund", amount: 80, title: "Treasury funded", hash: "f1", at: t },
  ];
  const g = groupReceipts(legacy);
  check("b: approved payment is ONE group, not 3 rows", g.length === 3);
  check("b: group keeps all 3 steps chronological",
    g[0].items.map((i) => i.kind).join(",") === "request,approved,paid");
  check("b: group status paid", g[0].status === "paid");
  check("b: payments filter counts groups (approved-paid + instant paid + fund)",
    g.filter((x) => groupMatches(x, "payments")).length === 3);
  check("b: approvals filter counts the one approval group",
    g.filter((x) => groupMatches(x, "approvals")).length === 1);
  check("b: blocked filter empty here",
    g.filter((x) => groupMatches(x, "blocked")).length === 0);
  check("b: all filter counts every group",
    g.filter((x) => groupMatches(x, "all")).length === g.length);

  // Rejected flow + blocked + pending request, with requestIds (new receipts).
  const mixed = [
    { kind: "blocked", amount: 99, title: "Blocked: Shopping Agent tried", hash: null, at: t + 9000 },
    { kind: "request", amount: 40, requestId: 9, title: "Ops Agent requested approval (#9)", hash: "r9", at: t + 8000 },
    { kind: "rejected", amount: 35, requestId: 8, title: "Request rejected by you", hash: "j8", at: t + 7000 },
    { kind: "request", amount: 35, requestId: 8, title: "Ops Agent requested approval (#8)", hash: "r8", at: t + 6000 },
    { kind: "paid", amount: 2, title: "Shopping Agent paid", hash: "p3", at: t + 5000 },
  ];
  const m = groupReceipts(mixed);
  check("b: rejected flow one group", m.length === 4 &&
    m[2].items.map((i) => i.kind).join(",") === "request,rejected" && m[2].status === "rejected");
  check("b: pending request group status requested", m[1].status === "requested");
  check("b: blocked stays its own group", m[0].status === "blocked" && m[0].items.length === 1);
  check("b: filter counts match shown groups (payments/approvals/blocked/all)",
    m.filter((x) => groupMatches(x, "payments")).length === 1 &&
    m.filter((x) => groupMatches(x, "approvals")).length === 2 &&
    m.filter((x) => groupMatches(x, "blocked")).length === 1 &&
    m.filter((x) => groupMatches(x, "all")).length === 4);

  // A small instant payment of the same amount must not be swallowed by an
  // open request group when it happened BEFORE the request.
  const tricky = [
    { kind: "request", amount: 30, title: "Ops Agent requested approval (#3)", hash: "r3", at: t + 2000 },
    { kind: "paid", amount: 30, title: "Research Agent paid", hash: "p4", at: t + 1000 },
  ];
  const tr = groupReceipts(tricky);
  check("b: earlier same-amount payment stays separate", tr.length === 2);
}


// ---- f. logout must not depend on native confirm() (suppressed in some
// embedded/automated browsers, which made the button look dead) ----
check("f: no native confirm() in logout path", !/[^.\w]confirm\(/.test(html.replace(/confirmLogout/g,"")));
check("f: in-page logout confirmation modal present",
  /id="logout-confirm"/.test(html) && /confirmLogout\(\)/.test(html));
check("f: logout verifies session is no longer live before claiming success",
  /api\/logout/.test(html) && /s\.mode === "live"/.test(html));
check("f: server logout deletes session and clears cookie",
  /sessions\.delete\(s\.id\)/.test(server) && /ac_session=;[^"]*Max-Age=0/.test(server));


// ---- h. Iris audit 27 Dec: CTA fits remaining cap, toast sync, honest strings ----
check("h: no 'instantly' claim left in the UI", !/instantly/i.test(html));
check("h: no 'Every item is on-chain' claim left in the UI",
  !/Every item is on-chain/.test(html) &&
  /Executed payments are on-chain/.test(html) &&
  /Blocked attempts are recorded here without a transaction/.test(html));
check("h: Ops demo CTA sized from remaining cap and treasury",
  /opsRemaining/.test(html) && /Math\.min\(opsRemaining, s\.treasury\.total\)/.test(html) &&
  /demoAmount/.test(html));
check("h: Ops demo CTA disabled when nothing above threshold fits",
  /not enough cap left for an approval demo/.test(html) &&
  /demoAmount == null/.test(html));
check("h: createDemo re-checks remaining cap and sends the sized amount",
  /amount > remaining/.test(html) &&
  /JSON\.stringify\(\{ agent: "ops", amount: amount \}\)/.test(html));
check("h: success toasts fire after the state refresh, not before",
  html.indexOf('refreshUntil(pkey, "Refreshing balance and activity"') <
    html.indexOf('toast(j.agent + " paid ') &&
  html.slice(html.indexOf("window.createDemo")).indexOf("refreshUntil") <
    html.slice(html.indexOf("window.createDemo")).indexOf('toast("Request #"'));
check("h: newer non-error toast replaces queued non-errors; errors preempt",
  /toastQueue = toastQueue\.filter\(function\(t\)\{ return t\.error; \}\)/.test(html) &&
  /toastCurrent && !toastCurrent\.error\) hideToast\(\)/.test(html));
// Pure CTA sizing rule, mirrored from dashboardHTML: never above the
// remaining cap/treasury, always above the threshold when offered.
{
  const size = (remaining, treasury, threshold) => {
    const ceiling = Math.floor(Math.min(remaining, treasury) * 100) / 100;
    let amt = ceiling > threshold
      ? Math.round(Math.min(ceiling, Math.max(30, threshold + 5)) * 100) / 100 : null;
    if (amt != null && amt <= threshold) amt = null;
    return amt;
  };
  check("h: fresh pool offers the classic 30", size(50, 80, 25) === 30);
  check("h: remaining cap 20 under threshold 25 offers nothing (Iris case)",
    size(20, 45, 25) === null);
  check("h: remaining cap 28 offers 28, not 30", size(28, 45, 25) === 28);
  check("h: treasury limits the offer", size(50, 26.5, 25) === 26.5);
  check("h: raised threshold still offers above it within cap",
    size(50, 80, 40) === 45);
  check("h: threshold at/above ceiling offers nothing", size(30, 80, 30) === null);
}

// ---- g. audit fixes: server/API hardening (integration + unit) ----
// Import the real server module (it only listens when run directly) and
// drive it over HTTP on an ephemeral port with injected fake sessions.
// No chain calls: validation/rate-limit/auth paths all fail before RPC.
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "agentcard-test-"));
process.env.SESSION_STORE_PATH = path.join(tmpDir, "sessions.enc.json");
delete process.env.FEE_SECRET;
delete process.env.SESSION_ENCRYPTION_KEY;
const srv = await import("./server.mjs");
const T = srv.__test;
await new Promise((r) => srv.httpServer.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${srv.httpServer.address().port}`;
const fakeSession = (id, extra = {}) => {
  const s = { id, ready: true, createdAt: Date.now(), wallet: "CFAKEWALLET",
    owner: { publicKey: () => "GFAKEOWNER", secret: () => "SFAKE" },
    threshold: 25, requestIds: [], requestMeta: {}, receipts: [],
    apiKeys: {}, idempotency: {}, agentNames: {},
    agents: {
      research: { name: "Research Agent", rule: 2, cap: 30, kp: { secret: () => "SFAKE" } },
      shopping: { name: "Shopping Agent", rule: 3, cap: 10, kp: { secret: () => "SFAKE" } },
      ops: { name: "Ops Agent", rule: 1, cap: 50, kp: { secret: () => "SFAKE" } },
    }, ...extra };
  T.sessions.set(id, s);
  return s;
};
const post = async (p, { cookie, body, rawBody, headers = {} } = {}) => {
  const r = await fetch(base + p, { method: "POST",
    headers: { "Content-Type": "application/json",
      ...(cookie ? { Cookie: `ac_session=${cookie}` } : {}), ...headers },
    body: rawBody !== undefined ? rawBody : JSON.stringify(body ?? {}) });
  return { status: r.status, headers: r.headers,
    body: await r.json().catch(() => null) };
};

// healthz + security headers
{
  const r = await fetch(base + "/healthz");
  const j = await r.json();
  check("g: healthz is only {ok:true}", r.status === 200 &&
    Object.keys(j).length === 1 && j.ok === true);
  check("g: security headers present",
    /frame-ancestors 'none'/.test(r.headers.get("content-security-policy") || "") &&
    r.headers.get("x-content-type-options") === "nosniff" &&
    r.headers.get("x-frame-options") === "DENY" &&
    r.headers.get("referrer-policy") === "no-referrer");
  check("g: no HSTS on plain http", !r.headers.get("strict-transport-security"));
  const r2 = await fetch(base + "/healthz", { headers: { "x-forwarded-proto": "https" } });
  check("g: HSTS when https", Boolean(r2.headers.get("strict-transport-security")));
  const pageRes = await fetch(base + "/");
  check("g: page carries CSP allowing inline app",
    pageRes.status === 200 &&
    /script-src 'self' 'unsafe-inline'/.test(pageRes.headers.get("content-security-policy") || ""));
  await pageRes.text();
}

// strict validation (400 + code, never 500)
{
  const id = "a".repeat(32);
  fakeSession(id);
  const cases = [
    ["/api/pay", { agent: "ops", amount: "5" }, "string amount"],
    ["/api/pay", { agent: "ops", amount: 25.004 }, ">2 decimals"],
    ["/api/pay", { agent: "ops", amount: true }, "boolean amount"],
    ["/api/pay", { agent: "__proto__", amount: 5 }, "__proto__ agent"],
    ["/api/pay", { agent: "constructor", amount: 5 }, "constructor agent"],
    ["/api/cap", { agent: "ops", cap: "50" }, "string cap"],
    ["/api/threshold", { threshold: 25.005 }, "threshold >2 decimals"],
    ["/api/decide", { id: 1, approve: "true" }, "string approve"],
    ["/api/decide", { id: -1, approve: true }, "negative id"],
    ["/api/decide", { id: 1.5, approve: true }, "fractional id"],
    ["/api/settings", { displayName: "x".repeat(41) }, "displayName too long"],
    ["/api/settings", { displayName: 42 }, "displayName not string"],
    ["/api/settings", { agentNames: { ops: "y".repeat(33) } }, "agent name too long"],
    ["/api/settings", { agentNames: { nope: "x" } }, "unknown agent name key"],
    ["/api/keys", { agent: "__proto__" }, "keys __proto__ agent"],
  ];
  for (const [p, body, label] of cases) {
    const r = await post(p, { cookie: id, body });
    check(`g: validation 400 (${label})`, r.status === 400 && Boolean(r.body.code),
      `${r.status} ${JSON.stringify(r.body)}`);
  }
  const badJson = await post("/api/pay", { cookie: id, rawBody: "{nope" });
  check("g: invalid JSON -> 400 not 500", badJson.status === 400 && badJson.body.code === "invalid_json");
  const huge = await post("/api/settings", { cookie: id,
    rawBody: JSON.stringify({ displayName: "x".repeat(20000) }) });
  check("g: oversized body -> 413", huge.status === 413);
  const arr = await post("/api/pay", { cookie: id, rawBody: "[1,2]" });
  check("g: array body -> 400", arr.status === 400);
  // Reset names to empty is allowed (clears the override).
  const set = await post("/api/settings", { cookie: id,
    body: { displayName: "Alfa", agentNames: { ops: "Boss" } } });
  const reset = await post("/api/settings", { cookie: id,
    body: { displayName: "", agentNames: { ops: "" } } });
  check("g: empty name resets override",
    set.status === 200 && reset.status === 200 &&
    reset.body.displayName === "Demo User" && !reset.body.agentNames.ops);
}

// Origin guard
{
  const id = "b".repeat(32);
  fakeSession(id);
  const foreign = await post("/api/settings", { cookie: id, body: {},
    headers: { Origin: "https://evil.example" } });
  check("g: foreign Origin POST -> 403", foreign.status === 403);
  const same = await post("/api/settings", { cookie: id, body: {},
    headers: { Origin: base } });
  check("g: same Origin POST passes", same.status === 200);
}

// dashboard write rate limit: 30/min/session then 429 + Retry-After
{
  const id = "c".repeat(32);
  fakeSession(id);
  let last;
  for (let i = 0; i < 31; i++) {
    last = await post("/api/pay", { cookie: id, body: { agent: "ops", amount: "x" } });
    if (i < 30 && last.status !== 400) break;
  }
  check("g: 31st dashboard write in a minute -> 429 + Retry-After",
    last.status === 429 && Boolean(last.headers.get("retry-after")));
}

// job token is not a session; polling rotates the session id once
{
  const oldId = "d".repeat(32);
  const token = "e".repeat(32);
  fakeSession(oldId);
  T.jobs.set(token, { step: "Your AgentCard is live", stepIndex: 5, done: true,
    error: null, sessionId: oldId, ip: "127.0.0.1", rotated: false,
    startedAt: Date.now(), updatedAt: Date.now() });
  const asCookie = await fetch(base + "/api/state",
    { headers: { Cookie: `ac_session=${token}` } }).then((r) => r.json());
  check("g: job token cannot be used as session cookie", asCookie.mode === "example");
  const poll = await fetch(base + "/api/provision/" + token);
  const pollBody = await poll.json();
  const setCookie = poll.headers.get("set-cookie") || "";
  const newId = /ac_session=([a-f0-9]{32})/.exec(setCookie)?.[1];
  check("g: polling response is status-only {done,step,stepIndex,error}",
    Object.keys(pollBody).sort().join(",") === "done,error,step,stepIndex");
  check("g: session id rotated on provisioning done",
    Boolean(newId) && newId !== oldId && !T.sessions.has(oldId) && T.sessions.has(newId));
  const poll2 = await fetch(base + "/api/provision/" + token);
  check("g: rotation happens once", !poll2.headers.get("set-cookie"));
  await poll2.json();
}

// session expiry (7 days) enforced in sessionOf + sweeper
{
  const id = "f".repeat(32);
  fakeSession(id, { createdAt: Date.now() - 8 * 24 * 3600_000 });
  const st = await fetch(base + "/api/state",
    { headers: { Cookie: `ac_session=${id}` } }).then((r) => r.json());
  check("g: expired session -> example state and removed",
    st.mode === "example" && !T.sessions.has(id));
  const id2 = "1".repeat(32);
  fakeSession(id2, { createdAt: Date.now() - 8 * 24 * 3600_000 });
  T.sweep();
  check("g: sweeper removes expired sessions", !T.sessions.has(id2));
}

// cookie Secure flag follows https, not forced on local http
{
  const httpOut = await post("/api/logout", { body: {} });
  check("g: logout cookie cleared, no Secure on http",
    /Max-Age=0/.test(httpOut.headers.get("set-cookie") || "") &&
    !/Secure/.test(httpOut.headers.get("set-cookie") || ""));
  const httpsOut = await post("/api/logout", { body: {},
    headers: { "x-forwarded-proto": "https" } });
  check("g: Secure cookie when https",
    /; Secure/.test(httpsOut.headers.get("set-cookie") || ""));
}

// persist failure honesty: logout/settings 500, session still gone in memory
{
  const blocker = path.join(tmpDir, "blocker");
  fs.writeFileSync(blocker, "x");
  const goodPath = T.getStorePath();
  T.setStorePath(path.join(blocker, "sessions.enc.json"));
  const id = "2".repeat(32);
  fakeSession(id);
  const settings = await post("/api/settings", { cookie: id, body: { displayName: "Alfa" } });
  check("g: settings persist failure -> 500 persist_failed",
    settings.status === 500 && settings.body.code === "persist_failed");
  const logout = await post("/api/logout", { cookie: id, body: {} });
  check("g: logout persist failure -> 500, session deleted in memory",
    logout.status === 500 && logout.body.code === "persist_failed" &&
    !T.sessions.has(id));
  T.setStorePath(goodPath);
}

// corrupt store: backed up, not silently discarded
{
  const corruptPath = path.join(tmpDir, "corrupt.json");
  fs.writeFileSync(corruptPath, "not json at all");
  const goodPath = T.getStorePath();
  T.setStorePath(corruptPath);
  T.loadSessions();
  const backups = fs.readdirSync(tmpDir).filter((f) => f.startsWith("corrupt.json.corrupt-"));
  check("g: corrupt store backed up to .corrupt-<ts>", backups.length === 1);
  T.setStorePath(goodPath);
}

// production without encryption key env fails to start
{
  const env = { ...process.env, RAILWAY_ENVIRONMENT: "production" };
  delete env.FEE_SECRET;
  delete env.SESSION_ENCRYPTION_KEY;
  const child = spawnSync(process.execPath,
    ["--input-type=module", "-e",
     `await import(${JSON.stringify(path.join(DIR, "server.mjs"))});`],
    { env, encoding: "utf8", timeout: 30000 });
  check("g: Railway without SESSION_ENCRYPTION_KEY/FEE_SECRET refuses to start",
    child.status !== 0 && /SESSION_ENCRYPTION_KEY/.test(child.stderr || ""));
}

// unit: parseAmount / pendingDecision / thresholdFor / clientIp / env limits
{
  const throws400 = (fn) => { try { fn(); return false; }
    catch (e) { return e.status === 400; } };
  check("g: parseAmount rejects string/bool/null/array/>2dp",
    throws400(() => srv.parseAmount("5")) && throws400(() => srv.parseAmount(true)) &&
    throws400(() => srv.parseAmount(null)) && throws400(() => srv.parseAmount([5])) &&
    throws400(() => srv.parseAmount(25.004)));
  check("g: parseAmount accepts 25.10 and 0 threshold",
    srv.parseAmount(25.1) === 25.1 && srv.parseAmount(0, "threshold", 0) === 0);
  check("g: pending cap: 3 pending blocks a 4th",
    srv.pendingDecision([{ amount: 1 }, { amount: 1 }, { amount: 1 }], 30, 50)?.code === "pending_limit");
  check("g: pending reserve: total may not exceed remaining cap",
    srv.pendingDecision([{ amount: 30 }], 25, 50)?.code === "pending_reserve" &&
    srv.pendingDecision([{ amount: 20 }], 30, 50) === null);
  check("g: thresholdFor uses per-agent divergence",
    srv.thresholdFor({ threshold: 25, thresholdByAgent: { ops: 40 } }, "ops") === 40 &&
    srv.thresholdFor({ threshold: 25, thresholdByAgent: { ops: 40 } }, "research") === 25 &&
    srv.thresholdFor({ threshold: 25 }, "ops") === 25);
  check("g: clientIp prefers valid X-Real-IP",
    srv.clientIpFrom({ "x-real-ip": "203.0.113.5", "x-forwarded-for": "1.2.3.4, 198.51.100.2" }, "10.0.0.1") === "203.0.113.5");
  check("g: clientIp invalid X-Real-IP -> last XFF entry",
    srv.clientIpFrom({ "x-real-ip": "not-an-ip", "x-forwarded-for": "1.2.3.4, 198.51.100.2" }, "10.0.0.1") === "198.51.100.2");
  check("g: clientIp garbage headers -> socket",
    srv.clientIpFrom({ "x-forwarded-for": "garbage" }, "10.0.0.1") === "10.0.0.1");
  check("g: env limits fail closed to default",
    srv.envPositiveInt("X", 10, "0") === 10 && srv.envPositiveInt("X", 10, "-3") === 10 &&
    srv.envPositiveInt("X", 10, "abc") === 10 && srv.envPositiveInt("X", 10, "7") === 7 &&
    srv.envPositiveInt("X", 10, undefined) === 10);
  // assertSessionLive: queued work for a deleted session is cancelled.
  const ghost = fakeSession("3".repeat(32));
  T.sessions.delete(ghost.id);
  let liveThrew = false;
  try { T.assertSessionLive(ghost); } catch (e) { liveThrew = e.status === 401; }
  check("g: assertSessionLive rejects deleted session", liveThrew);
}

// unit: bounded queue (length + wait timeout abandons unstarted work)
{
  const saved = { ...T.QUEUE };
  T.QUEUE.max = 2; T.QUEUE.waitMs = 50;
  let release;
  const blocker = new Promise((r) => { release = r; });
  const first = T.enqueue(() => blocker);
  let secondRan = false;
  const second = T.enqueue(async () => { secondRan = true; }).catch((e) => e);
  const third = await T.enqueue(async () => {}).catch((e) => e);
  check("g: queue full -> 503", third.status === 503 && third.code === "queue_full");
  const secondResult = await second;
  check("g: queue wait timeout -> 503, job abandoned",
    secondResult.status === 503 && secondResult.code === "queue_timeout");
  release();
  await first;
  await new Promise((r) => setTimeout(r, 20));
  check("g: abandoned job never runs", secondRan === false);
  Object.assign(T.QUEUE, saved);
}

// static: audit mechanisms present in server source
check("g: friendbot bounded + ok-checked + XLM fallback",
  /AbortController/.test(server) && /res\.ok/.test(server) &&
  /funding XLM from fee account/.test(server));
check("g: RPC timeouts + ambiguous poll handling",
  /withTimeout/.test(server) && /ambiguous/.test(server));
check("g: pending reserve enforced in createRequest before submit",
  /pendingForAgent/.test(server) && /MAX_PENDING_PER_AGENT = 3/.test(server));
check("g: no hardcoded session key fallback",
  !/agentcard-testnet-demo-only/.test(server) && /randomBytes\(32\)/.test(server));
check("g: failed provisioning still counts toward quota (no refund)",
  !/provisionLog\.splice/.test(server));
check("g: one provisioning per IP guard (two tabs)",
  /activeProvisionByIp/.test(server) && /provision_in_progress/.test(server));
check("g: orphan cleanup logs + returns funded USDC",
  /cleanupOrphan/.test(server) && /provision orphan/.test(server));
check("g: state resilient (allSettled + warnings + canReject)",
  /Promise\.allSettled/.test(server) && /warnings/.test(server) &&
  /canReject: status === 0/.test(server));
check("g: threshold rollback + per-agent divergence",
  /rolled back/.test(server) && /thresholdByAgent/.test(server));
check("g: blocked receipts recorded with agent + requestId grouping",
  /recordBlocked/.test(server) && /agentName: name/.test(server));
check("g: healthz exposes no pool/session data",
  !/provisionLastHour/.test(server) && !/pool: poolState/.test(server));

srv.httpServer.close();

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
