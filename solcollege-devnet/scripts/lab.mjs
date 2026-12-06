// Shared helpers for the Sol.College Devnet Marinade liquid-staking lab. Never prints keys or the RPC URL.
import fs from "node:fs";
import os from "node:os";
import anchor from "@coral-xyz/anchor";
import { Connection, Keypair, PublicKey, Transaction, ComputeBudgetProgram, LAMPORTS_PER_SOL } from "@solana/web3.js";
import { getAssociatedTokenAddressSync, createAssociatedTokenAccountIdempotentInstruction, TOKEN_PROGRAM_ID } from "@solana/spl-token";

export const IDL = JSON.parse(fs.readFileSync(new URL("../idl.json", import.meta.url)));
export const PROGRAM = new PublicKey(IDL.address);
export { TOKEN_PROGRAM_ID, LAMPORTS_PER_SOL };

const cfg = fs.readFileSync(os.homedir() + "/.config/solana/cli/config.yml", "utf8");
const RPC_URL = process.env.RPC_URL || cfg.match(/json_rpc_url:\s*"?([^"\n]+)"?/)[1];
export const conn = new Connection(RPC_URL, "confirmed");
const loadKp = (p) => Keypair.fromSecretKey(new Uint8Array(JSON.parse(fs.readFileSync(p))));
export const admin = loadKp(os.homedir() + "/.config/solana/id.json");
const KEYDIR = process.env.KEYDIR || os.homedir() + "/.config/solcollege-marinade";
// Lab identities and one-off account keypairs live outside the repo (0600); only public keys reach state.json.
export function keyFile(name) {
  const p = `${KEYDIR}/${name}.json`;
  if (!fs.existsSync(p)) fs.writeFileSync(p, JSON.stringify([...Keypair.generate().secretKey]), { mode: 0o600 });
  return loadKp(p);
}
export const program = (kp) => new anchor.Program(IDL, new anchor.AnchorProvider(conn, new anchor.Wallet(kp), { commitment: "confirmed" }));

const STATE = new URL("./state.json", import.meta.url);
export const state = fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE)) : {};
export const save = () => fs.writeFileSync(STATE, JSON.stringify(state, null, 1) + "\n");
fs.mkdirSync(new URL("./logs/", import.meta.url), { recursive: true });
const LOG = new URL(`./logs/marinade-${new Date().toISOString().slice(0, 10)}.jsonl`, import.meta.url);
const J = (k, v) => (typeof v === "bigint" ? String(v) : v?.constructor?.name === "BN" ? v.toString() : v);
export const log = (o) => { const r = { t: new Date().toISOString(), ...o }; fs.appendFileSync(LOG, JSON.stringify(r, J) + "\n"); console.log(JSON.stringify(r, J)); };

// PDAs: Marinade seeds every PDA with the state address bytes first (programs/marinade-finance/src/state).
const pda = (st, seed) => PublicKey.findProgramAddressSync([st.toBuffer(), Buffer.from(seed)], PROGRAM)[0];
export const pdas = (st) => ({
  reserve: pda(st, "reserve"), msolMintAuth: pda(st, "st_mint"), lpMintAuth: pda(st, "liq_mint"),
  solLeg: pda(st, "liq_sol"), msolLegAuth: pda(st, "liq_st_sol_authority"),
  stakeDeposit: pda(st, "deposit"), stakeWithdraw: pda(st, "withdraw"),
});
export const dupFlag = (st, vote) => PublicKey.findProgramAddressSync([st.toBuffer(), Buffer.from("unique_validator"), vote.toBuffer()], PROGRAM)[0];
export const ata = (owner, mint) => getAssociatedTokenAddressSync(mint, owner, true);
export const ataIx = (payer, owner, mint) => createAssociatedTokenAccountIdempotentInstruction(payer, ata(owner, mint), owner, mint);
export const bal = async (acc) => { try { return BigInt((await conn.getTokenAccountBalance(acc)).value.amount); } catch { return 0n; } };

export async function send(label, ixs, signers, extra = {}) {
  const tx = new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 20_000 }), ...ixs);
  for (let attempt = 0; ; attempt++) {
    try {
      const sig = await anchor.web3.sendAndConfirmTransaction(conn, tx, signers, { commitment: "confirmed" });
      log({ label, ok: true, sig, ...extra }); return sig;
    } catch (e) {
      if (attempt < 2 && /blockhash|expired|timed out|429|fetch failed|TLS/i.test(String(e))) continue;
      log({ label, ok: false, err: String(e).slice(0, 400), logs: (e.logs || []).slice(-4) }); throw e;
    }
  }
}
// Negative case: skip preflight so the rejection lands on-chain with its error and signature.
export async function sendExpectFail(label, ixs, signers) {
  const tx = new Transaction().add(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 20_000 }), ...ixs);
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
  tx.recentBlockhash = blockhash; tx.feePayer = signers[0].publicKey; tx.sign(...signers);
  const sig = await conn.sendRawTransaction(tx.serialize(), { skipPreflight: true });
  await conn.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, "confirmed").catch(() => {});
  let t; for (let i = 0; i < 20 && !t; i++) { t = await conn.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }); if (!t) await new Promise((r) => setTimeout(r, 1500)); }
  const logs = (t?.meta?.logMessages || []).filter((l) => /Error|failed|AnchorError/.test(l)).slice(0, 2);
  const rejected = !!t?.meta?.err;
  log({ label, ok: rejected, expected_failure: true, sig, err: t?.meta?.err, logs });
  if (!rejected) throw new Error("expected rejection did not happen: " + label);
  return sig;
}
export const sol = (n) => BigInt(Math.round(n * 1e9));
