// Fund the UI-harness wallet (~/.config/solcollege-marinade/ui-tester.json) with devnet SOL from the lab admin.
import { SystemProgram } from "@solana/web3.js";
import * as L from "./lab.mjs";
const t = L.keyFile("ui-tester"), want = L.sol(Number(process.argv[2] || 0.4));
const have = BigInt(await L.conn.getBalance(t.publicKey));
if (have < want) await L.send(`fund ui-tester ${t.publicKey.toBase58()} to ${want} lamports`, [SystemProgram.transfer({ fromPubkey: L.admin.publicKey, toPubkey: t.publicKey, lamports: Number(want - have) })], [L.admin]);
else console.log("ui-tester already has", String(have));
