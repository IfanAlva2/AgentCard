// AgentCard dashboard checks — Iris review package (17 Dec 2026).
// Static checks over app.html/server.mjs + unit checks over the pure
// history-grouping logic extracted from app.html. Run: node test.mjs
import fs from "node:fs";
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

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
