// One-command testnet re-deploy insurance.
//
// Stellar testnet resets periodically and wipes every contract. If that
// happens, rebuild the wasms (see README "Contracts"), then run:
//
//   FEE_SECRET=S... WASM_DIR=/path/to/wasm/release node scripts/redeploy-testnet.mjs
//
// It uploads + deploys the approval policy, spending-limit policy and
// ed25519 verifier, uploads the smart-account wasm, and prints the env
// vars to set on the dashboard service. Testnet only. Never mainnet keys.
import fs from "node:fs";
import path from "node:path";
import {
  rpc, TransactionBuilder, Operation, Keypair, Networks, BASE_FEE, Address, hash,
} from "@stellar/stellar-sdk";

const server = new rpc.Server(process.env.RPC_URL || "https://soroban-testnet.stellar.org");
if (!process.env.FEE_SECRET) { console.error("FEE_SECRET env required (testnet account)"); process.exit(1); }
const fee = Keypair.fromSecret(process.env.FEE_SECRET);
const WASM_DIR = process.env.WASM_DIR || ".";
const FILES = {
  APPROVAL_POLICY: "multisig_approval_policy_example.wasm",
  SPENDING_POLICY: "multisig_spending_limit_policy_example.wasm",
  VERIFIER: "multisig_ed25519_verifier_example.wasm",
  WALLET_WASM_HASH: "multisig_agent_account_v2_example.wasm",
};

async function submit(op) {
  const account = await server.getAccount(fee.publicKey());
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: Networks.TESTNET })
    .addOperation(op).setTimeout(120).build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error("sim: " + sim.error.split("\n")[0]);
  const ready = rpc.assembleTransaction(tx, sim).build();
  ready.sign(fee);
  const sent = await server.sendTransaction(ready);
  const res = await server.pollTransaction(sent.hash, { attempts: 30 });
  if (res.status !== "SUCCESS") throw new Error("tx failed " + sent.hash);
  return { hash: sent.hash, res };
}

const out = {};
for (const [envName, file] of Object.entries(FILES)) {
  const wasmPath = path.join(WASM_DIR, file);
  if (!fs.existsSync(wasmPath)) { console.error(`missing ${wasmPath} — build wasms first (README)`); process.exit(1); }
  const wasm = fs.readFileSync(wasmPath);
  const wasmHash = hash(wasm);
  await submit(Operation.uploadContractWasm({ wasm })).catch((e) => {
    if (!/already|exist/i.test(e.message)) throw e;
  });
  if (envName === "WALLET_WASM_HASH") {
    out[envName] = wasmHash.toString("hex");
    console.log(`${envName}=${out[envName]} (wasm uploaded, instantiated per visitor)`);
    continue;
  }
  const salt = hash(Buffer.from("agentcard-redeploy-" + envName + "-" + Date.now()));
  const created = await submit(Operation.createCustomContract({
    address: new Address(fee.publicKey()), wasmHash, salt, constructorArgs: [],
  }));
  out[envName] = Address.fromScAddress(created.res.returnValue.address()).toString();
  console.log(`${envName}=${out[envName]} (deploy tx ${created.hash})`);
}
console.log("\nSet these on the dashboard service, then restart it:");
for (const [k, v] of Object.entries(out)) console.log(`${k}=${v}`);
