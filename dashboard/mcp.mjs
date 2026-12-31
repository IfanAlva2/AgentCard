// AgentCard MCP wrapper (thin, testnet demo).
//
// Exposes exactly the three per-agent API capabilities as MCP tools over
// stdio JSON-RPC: request_payment, check_cap, check_approval_status.
// It is a wrapper over the same HTTP API with the same per-agent key —
// there is deliberately no tool to raise a cap, change the threshold,
// approve/reject, or manage API keys / the recipient allowlist. Those
// stay human-only in the dashboard.
//
// Run: AGENTCARD_API_KEY=<per-agent key> node mcp.mjs
// Optional: AGENTCARD_API_URL (default http://127.0.0.1:8080).
// The key is read from the environment and never logged.
import readline from "node:readline";
import { pathToFileURL } from "node:url";

export const MCP_TOOLS = [
  {
    name: "request_payment",
    description:
      "Request a payment from your AgentCard pool. At/below the approval " +
      "threshold it pays automatically; above it, it waits in the human " +
      "approval queue. Recipient defaults to the demo merchant, or an " +
      "address on the human-managed allowlist.",
    inputSchema: {
      type: "object",
      properties: {
        amount: { type: "number", description: "Amount in USDC (0.01-1000, max 2 decimals)" },
        idempotency_key: { type: "string", description: "Unique retry-safe key (8-128 chars)" },
        recipient: { type: "string", description: "Optional allowlisted recipient address" },
      },
      required: ["amount", "idempotency_key"],
    },
  },
  {
    name: "check_cap",
    description: "Check your agent's cap, used amount, remaining cap and approval threshold.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "check_approval_status",
    description: "Check the status of one of your approval payment requests by id.",
    inputSchema: {
      type: "object",
      properties: {
        request_id: { type: "integer", description: "Approval request id" },
      },
      required: ["request_id"],
    },
  },
];

export function createMcpHandler({
  apiUrl = process.env.AGENTCARD_API_URL || "http://127.0.0.1:8080",
  apiKey = process.env.AGENTCARD_API_KEY || "",
  fetchImpl = fetch,
} = {}) {
  const base = String(apiUrl).replace(/\/+$/, "");
  async function callApi(method, pathname, body) {
    if (!apiKey) throw new Error("AGENTCARD_API_KEY is not set");
    const res = await fetchImpl(base + pathname, {
      method,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      throw new Error((data && data.error) || `AgentCard API HTTP ${res.status}`);
    }
    return data;
  }

  async function callTool(name, args = {}) {
    if (name === "request_payment") {
      const body = { amount: args.amount, idempotency_key: args.idempotency_key };
      if (args.recipient !== undefined) body.recipient = args.recipient;
      return callApi("POST", "/v1/payments", body);
    }
    if (name === "check_cap") return callApi("GET", "/v1/agent");
    if (name === "check_approval_status") {
      if (!Number.isInteger(args.request_id) || args.request_id < 0) {
        throw new Error("request_id must be a non-negative integer");
      }
      return callApi("GET", `/v1/payments/${args.request_id}`);
    }
    throw new Error(`unknown tool: ${name}`);
  }

  // One JSON-RPC message in, one response object (or null) out.
  async function handle(msg) {
    const id = msg?.id ?? null;
    try {
      if (msg?.method === "initialize") {
        return { jsonrpc: "2.0", id, result: {
          protocolVersion: msg.params?.protocolVersion || "2024-11-05",
          capabilities: { tools: {} },
          serverInfo: { name: "agentcard", version: "0.1.0" },
        } };
      }
      if (msg?.method === "notifications/initialized") return null;
      if (msg?.method === "tools/list") {
        return { jsonrpc: "2.0", id, result: { tools: MCP_TOOLS } };
      }
      if (msg?.method === "tools/call") {
        const result = await callTool(msg.params?.name, msg.params?.arguments || {});
        return { jsonrpc: "2.0", id, result: {
          content: [{ type: "text", text: JSON.stringify(result) }],
          structuredContent: result,
        } };
      }
      return { jsonrpc: "2.0", id,
        error: { code: -32601, message: `method not found: ${msg?.method}` } };
    } catch (e) {
      return { jsonrpc: "2.0", id, result: {
        content: [{ type: "text", text: String(e.message || e) }],
        isError: true,
      } };
    }
  }

  return { handle, callTool, tools: MCP_TOOLS };
}

const isMain = process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const mcp = createMcpHandler();
  const rl = readline.createInterface({ input: process.stdin });
  rl.on("line", async (line) => {
    if (!line.trim()) return;
    let msg;
    try { msg = JSON.parse(line); }
    catch {
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: null,
        error: { code: -32700, message: "parse error" } }) + "\n");
      return;
    }
    const out = await mcp.handle(msg);
    if (out) process.stdout.write(JSON.stringify(out) + "\n");
  });
}
