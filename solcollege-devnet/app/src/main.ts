// Sol.College Devnet app for Marinade liquid staking (marinade-finance/liquid-staking-program).
// Every instruction is built from the program's own IDL with Anchor; quotes use the program's own share math (programs/marinade-finance/src/calc.rs).
import { Buffer } from "buffer";
(globalThis as any).Buffer = Buffer;
import "./style.css";
import { AnchorProvider, Program, BN } from "@coral-xyz/anchor";
import { Connection, PublicKey, Transaction, SystemProgram, ComputeBudgetProgram, TransactionInstruction, Keypair, SYSVAR_CLOCK_PUBKEY, SYSVAR_RENT_PUBKEY } from "@solana/web3.js";
import { getAssociatedTokenAddressSync, createAssociatedTokenAccountIdempotentInstruction, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { getWallets } from "@wallet-standard/app";
import idl from "./idl.json";
import d from "./deployment.json";

const RPC = "https://api.devnet.solana.com";
const CHAIN = "solana:devnet";
const conn = new Connection(RPC, "confirmed");
const PROGRAM = new PublicKey(idl.address);
const K = (s: string) => new PublicKey(s);
const ST = K(d.state), MSOL = K(d.msolMint), LP = K(d.lpMint), MSOL_LEG = K(d.msolLeg), RESERVE = K(d.reserve), SOL_LEG = K(d.solLeg);
const MSOL_AUTH = K(d.msolMintAuthority), LP_AUTH = K(d.lpMintAuthority), LEG_AUTH = K(d.msolLegAuthority), TREASURY = K(d.treasuryMsol);
const TICKET_LEN = 8 + 32 + 32 + 8 + 8, WAIT_SECONDS = 30 * 60;
const EXPLORER = (k: string, t = "address") => `https://explorer.solana.com/${t}/${k}?cluster=devnet`;
const $ = (id: string) => document.getElementById(id)!;
const tid = (t: string) => document.querySelector(`[data-testid="${t}"]`) as HTMLElement;
const short = (s: string) => s.slice(0, 4) + "…" + s.slice(-4);
const readOnly = { publicKey: PublicKey.default, signTransaction: async (t: any) => t, signAllTransactions: async (t: any) => t };
const program = new Program(idl as any, new AnchorProvider(conn, readOnly as any, { commitment: "confirmed" }));
const ata = (o: PublicKey, m: PublicKey) => getAssociatedTokenAddressSync(m, o, true);
const big = (x: any) => BigInt(x.toString());

let me: PublicKey | null = null, wallet: any = null, account: any = null, busy = false;
type Pool = { virt: bigint; supply: bigint; staked: bigint; reserve: bigint; rentTok: bigint; liqSol: bigint; liqMsol: bigint; lpSupply: bigint;
  minFee: bigint; maxFee: bigint; target: bigint; depositFee: bigint; delayedFee: bigint; minWithdraw: bigint; epoch: bigint; epochStart: number; now: number };
let pool: Pool | null = null;
let bal = { sol: 0n, msol: 0n, lp: 0n };

// ---------- math (programs/marinade-finance/src/calc.rs, state/mod.rs, state/liq_pool.rs) ----------
const prop = (a: bigint, num: bigint, den: bigint) => (den === 0n ? a : (a * num) / den);
const msolFromSol = (l: bigint) => (pool!.supply === 0n ? l : prop(l, pool!.supply, pool!.virt));
const solFromMsol = (m: bigint) => prop(m, pool!.virt, pool!.supply);
function liquidFeeBp(removeLamports: bigint) {
  const p = pool!, avail = p.liqSol;
  if (removeLamports >= avail) return p.maxFee;
  const after = avail - removeLamports;
  return after >= p.target ? p.minFee : p.maxFee - prop(p.maxFee - p.minFee, after, p.target);
}
function fmt(v: bigint, dec: number) { const neg = v < 0n; if (neg) v = -v; const s = v.toString().padStart(dec + 1, "0"); const i = s.slice(0, s.length - dec), f = s.slice(s.length - dec).replace(/0+$/, ""); return (neg ? "-" : "") + i.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (f ? "." + f : ""); }
function parse(str: string, dec: number): bigint | null {
  const t = str.trim(); if (!/^\d*\.?\d*$/.test(t) || t === "" || t === ".") return null;
  const [i, f = ""] = t.split("."); if (f.length > dec) return null;
  return BigInt(i || "0") * 10n ** BigInt(dec) + BigInt((f + "0".repeat(dec)).slice(0, dec) || "0");
}
const pct = (bp: bigint) => `${fmt(bp, 2)}%`;

// ---------- reading chain state ----------
const tokenBal = async (a: PublicKey) => { try { return BigInt((await conn.getTokenAccountBalance(a)).value.amount); } catch { return 0n; } };
async function loadPool() {
  const s: any = await (program.account as any).state.fetch(ST);
  const [liqSolLamports, liqMsol, epochInfo, clock] = await Promise.all([conn.getBalance(SOL_LEG), tokenBal(MSOL_LEG), conn.getEpochInfo("confirmed"), conn.getAccountInfo(SYSVAR_CLOCK_PUBKEY, "confirmed")]);
  // Clock sysvar: slot u64, epoch_start_timestamp i64, epoch u64, leader_schedule_epoch u64, unix_timestamp i64 (what claim checks)
  const cd = Buffer.from(clock!.data), epochStart = Number(cd.readBigInt64LE(8)), now = Number(cd.readBigInt64LE(32)), clockEpoch = BigInt(cd.readBigUInt64LE(16).toString());
  const staked = big(s.validatorSystem.totalActiveBalance), reserve = big(s.availableReserveBalance);
  const under = staked + big(s.stakeSystem.delayedUnstakeCoolingDown) + big(s.emergencyCoolingDown) + reserve;
  const virt = under > big(s.circulatingTicketBalance) ? under - big(s.circulatingTicketBalance) : 0n;
  const rentTok = big(s.rentExemptForTokenAcc);
  pool = { virt, supply: big(s.msolSupply), staked, reserve, rentTok, liqSol: BigInt(liqSolLamports) > rentTok ? BigInt(liqSolLamports) - rentTok : 0n, liqMsol,
    lpSupply: big(s.liqPool.lpSupply), minFee: BigInt(s.liqPool.lpMinFee.basisPoints), maxFee: BigInt(s.liqPool.lpMaxFee.basisPoints), target: big(s.liqPool.lpLiquidityTarget),
    depositFee: BigInt(s.depositSolFee.bpCents), delayedFee: BigInt(s.delayedUnstakeFee.bpCents), minWithdraw: big(s.minWithdraw),
    epoch: clockEpoch, epochStart, now };
  tid("price").textContent = pool.supply > 0n ? `${fmt(solFromMsol(1_000_000_000n), 9)} SOL per mSOL` : "1 SOL per mSOL";
  tid("tvl").textContent = fmt(under, 9) + " SOL";
  tid("staked").textContent = fmt(staked, 9) + " SOL";
  tid("reserve").textContent = fmt(reserve, 9) + " SOL";
  tid("supply").textContent = fmt(pool.supply, 9) + " mSOL";
  tid("liq-sol").textContent = fmt(pool.liqSol, 9) + " SOL";
  tid("liq-msol").textContent = fmt(liqMsol, 9) + " mSOL";
  tid("fee").textContent = `${pct(liquidFeeBp(0n))} (${pct(pool.minFee)} once the pool holds ${fmt(pool.target, 9)} SOL, up to ${pct(pool.maxFee)})`;
  tid("epoch").textContent = `${epochInfo.epoch} (${Math.floor((epochInfo.slotIndex * 100) / epochInfo.slotsInEpoch)}% done)`;
}
async function loadWallet() {
  if (!me) return;
  const [sol, msol, lp] = await Promise.all([conn.getBalance(me).then(BigInt), tokenBal(ata(me, MSOL)), tokenBal(ata(me, LP))]);
  bal = { sol, msol, lp };
  tid("wallet").textContent = me.toBase58();
  tid("bal-sol").textContent = fmt(sol, 9); tid("bal-msol").textContent = fmt(msol, 9);
  tid("msol-worth").textContent = pool && msol > 0n ? `${fmt(solFromMsol(msol), 9)} SOL` : "–";
  tid("lp-bal").textContent = fmt(lp, 9);
  if (pool && pool.lpSupply > 0n) {
    tid("lp-share").textContent = `${fmt((lp * 100_000_000n) / pool.lpSupply, 6)}%`;
    tid("lp-worth").textContent = lp > 0n ? `${fmt((lp * pool.liqSol) / pool.lpSupply, 9)} SOL + ${fmt((lp * pool.liqMsol) / pool.lpSupply, 9)} mSOL` : "–";
  }
  await loadTickets();
}
async function loadTickets() {
  const box = $("tickets");
  const accs = await conn.getProgramAccounts(PROGRAM, { commitment: "confirmed", filters: [{ dataSize: TICKET_LEN }, { memcmp: { offset: 8, bytes: ST.toBase58() } }, { memcmp: { offset: 40, bytes: me!.toBase58() } }] });
  const list = accs.map((a) => ({ key: a.pubkey, t: (program.coder.accounts as any).decode("ticketAccountData", a.account.data) })).filter((x) => big(x.t.lamportsAmount) > 0n);
  box.innerHTML = "";
  if (!list.length) { box.innerHTML = '<p class="small">No open tickets.</p>'; return; }
  for (const { key, t } of list) {
    const created = big(t.createdEpoch), due = created + 1n, el = document.createElement("div"); el.className = "ticket"; el.dataset.testid = "ticket";
    let when = "";
    if (pool!.epoch < due) when = `claimable in epoch ${due} (this is epoch ${pool!.epoch})`;
    else if (pool!.epoch === due && pool!.now - pool!.epochStart < WAIT_SECONDS) when = `claimable about ${Math.ceil((WAIT_SECONDS - (pool!.now - pool!.epochStart)) / 60)} min into epoch ${due}`;
    else when = "claimable now";
    el.innerHTML = `<span class="mono break">${fmt(big(t.lamportsAmount), 9)} SOL · ticket <a href="${EXPLORER(key.toBase58())}" target="_blank" rel="noopener">${short(key.toBase58())}</a> · ordered in epoch ${created}</span><span class="small">${when}</span>`;
    const b = document.createElement("button"); b.className = "btn"; b.textContent = "Claim SOL"; b.onclick = () => doClaim(key); el.appendChild(b);
    box.appendChild(el);
  }
}
const refresh = async () => { await loadPool(); await loadWallet(); stakeQuote(); unstakeQuote(); };

// ---------- UI: quotes ----------
function stakeQuote() {
  const el = $("stake-quote"), raw = ($("stake-amt") as HTMLInputElement).value;
  if (!pool || !raw) { el.textContent = "Enter an amount to see the mSOL you get."; return null; }
  const l = parse(raw, 9); if (!l) { el.textContent = "Enter an amount greater than 0."; return null; }
  const fee = (l * pool.depositFee) / 1_000_000n, m = msolFromSol(l - fee);
  el.textContent = `You get about ${fmt(m, 9)} mSOL${fee ? ` (deposit fee ${fmt(fee, 9)} SOL)` : ""}.`;
  return { l };
}
function unstakeQuote() {
  const el = $("unstake-quote"), raw = ($("unstake-amt") as HTMLInputElement).value;
  if (!pool || !raw) { el.textContent = "Enter an amount to compare both ways out."; return null; }
  const m = parse(raw, 9); if (!m) { el.textContent = "Enter an amount greater than 0."; return null; }
  const value = solFromMsol(m), feeBp = liquidFeeBp(value), msolFee = (m * feeBp) / 10_000n, now = solFromMsol(m - msolFee);
  const delayed = value - (value * pool.delayedFee) / 1_000_000n;
  const enough = now <= pool.liqSol;
  el.textContent = `Unstake now: about ${fmt(now, 9)} SOL (fee ${pct(feeBp)})${enough ? "" : ", more than the pool holds"}. Delayed: ${fmt(delayed, 9)} SOL after the next epoch boundary.`;
  return { m, enough };
}

// ---------- sending ----------
function status(html: string, cls = "") { const s = $("status"); s.className = "break small " + cls; s.innerHTML = html; }
async function sendIxs(label: string, ixs: TransactionInstruction[], extraSigners: Keypair[] = []) {
  if (!me || busy) return; busy = true; setBusy(true);
  try {
    status(`${label}: waiting for wallet…`);
    const tx = new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: 300_000 }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10_000 }), ...ixs);
    const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
    tx.recentBlockhash = blockhash; tx.feePayer = me;
    if (extraSigners.length) tx.partialSign(...extraSigners);
    const bytes = tx.serialize({ requireAllSignatures: false, verifySignatures: false });
    let sig: string;
    const st = wallet.features["solana:signTransaction"];
    if (st) {
      const [{ signedTransaction }] = await st.signTransaction({ account, chain: CHAIN, transaction: bytes });
      sig = await conn.sendRawTransaction(signedTransaction, { skipPreflight: false });
    } else {
      const [{ signature }] = await wallet.features["solana:signAndSendTransaction"].signAndSendTransaction({ account, chain: CHAIN, transaction: bytes });
      sig = (await import("bs58")).default.encode(signature);
    }
    status(`${label}: sent, confirming… <a href="${EXPLORER(sig, "tx")}" target="_blank" rel="noopener">/tx/${short(sig)}</a>`);
    const r = await conn.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, "confirmed");
    if (r.value.err) throw new Error("transaction failed on chain: " + JSON.stringify(r.value.err));
    // RPC nodes can lag a slot or two behind the confirmation: re-read until the wallet reflects this transaction.
    const key = () => `${bal.sol}|${bal.msol}|${bal.lp}`, before = key();
    for (let i = 0; i < 10; i++) { await refresh().catch(() => {}); if (key() !== before) break; await new Promise((res) => setTimeout(res, 1500)); }
    status(`${label} confirmed · <a href="${EXPLORER(sig, "tx")}" target="_blank" rel="noopener">/tx/${sig}</a>`, "ok");
  } catch (e: any) {
    const logs = (e?.logs || []).find((l: string) => /Error Message|Error:/.test(l)) || "";
    const msg = String(e?.message || e), hex = /custom program error: 0x([0-9a-f]+)/i.exec(msg), code = hex ? parseInt(hex[1], 16) : NaN;
    const known = (idl as any).errors?.find((x: any) => x.code === code);
    status(known ? `${label} rejected by the program: ${known.name} (${code}) – ${known.msg}` : `${label} failed: ${msg.slice(0, 220)} ${logs}`, "err");
  } finally { busy = false; setBusy(false); }
}
const BUTTONS = ["stake", "liquid", "delayed", "add-liq", "remove-liq"];
function setBusy(b: boolean) { for (const id of BUTTONS) ($(id) as HTMLButtonElement).disabled = b; document.querySelectorAll<HTMLButtonElement>(".ticket .btn").forEach((x) => (x.disabled = b)); }
const ataIx = (o: PublicKey, m: PublicKey) => createAssociatedTokenAccountIdempotentInstruction(o, ata(o, m), o, m);
const M = program.methods as any;

async function doStake() {
  if (!me) return; if (!stakeQuote()) { status("Enter a SOL amount greater than 0.", "err"); return; }
  await refresh(); const q = stakeQuote(); if (!q) return;
  if (q.l + 5_000_000n > bal.sol) { status("Not enough SOL for that stake (keep about 0.005 SOL for fees).", "err"); return; }
  const ix = await M.deposit(new BN(q.l.toString())).accountsPartial({ state: ST, msolMint: MSOL, liqPoolSolLegPda: SOL_LEG, liqPoolMsolLeg: MSOL_LEG, liqPoolMsolLegAuthority: LEG_AUTH,
    reservePda: RESERVE, transferFrom: me, mintTo: ata(me, MSOL), msolMintAuthority: MSOL_AUTH, systemProgram: SystemProgram.programId, tokenProgram: TOKEN_PROGRAM_ID }).instruction();
  await sendIxs(`Stake ${fmt(q.l, 9)} SOL`, [ataIx(me, MSOL), ix]);
}
async function unstakeGuard() {
  if (!me) return null; if (!unstakeQuote()) { status("Enter an mSOL amount greater than 0.", "err"); return null; }
  await refresh(); const q = unstakeQuote(); if (!q) return null;
  if (bal.msol === 0n) { status("You hold no mSOL yet: stake some SOL first.", "err"); return null; }
  if (q.m > bal.msol) { status(`Not enough mSOL: you hold ${fmt(bal.msol, 9)}.`, "err"); return null; }
  return q;
}
async function doLiquid() {
  const q = await unstakeGuard(); if (!q || !me) return;
  if (!q.enough) { status("The unstake pool does not hold enough SOL for that: unstake less or order a delayed unstake.", "err"); return; }
  const ix = await M.liquidUnstake(new BN(q.m.toString())).accountsPartial({ state: ST, msolMint: MSOL, liqPoolSolLegPda: SOL_LEG, liqPoolMsolLeg: MSOL_LEG, treasuryMsolAccount: TREASURY,
    getMsolFrom: ata(me, MSOL), getMsolFromAuthority: me, transferSolTo: me, systemProgram: SystemProgram.programId, tokenProgram: TOKEN_PROGRAM_ID }).instruction();
  await sendIxs(`Unstake ${fmt(q.m, 9)} mSOL now`, [ix]);
}
async function doDelayed() {
  const q = await unstakeGuard(); if (!q || !me) return;
  if (solFromMsol(q.m) < pool!.minWithdraw) { status("That amount is below the minimum withdrawal.", "err"); return; }
  const ticket = Keypair.generate(), lamports = await conn.getMinimumBalanceForRentExemption(TICKET_LEN);
  const ix = await M.orderUnstake(new BN(q.m.toString())).accountsPartial({ state: ST, msolMint: MSOL, burnMsolFrom: ata(me, MSOL), burnMsolAuthority: me, newTicketAccount: ticket.publicKey,
    clock: SYSVAR_CLOCK_PUBKEY, rent: SYSVAR_RENT_PUBKEY, tokenProgram: TOKEN_PROGRAM_ID }).instruction();
  await sendIxs(`Order delayed unstake of ${fmt(q.m, 9)} mSOL`, [SystemProgram.createAccount({ fromPubkey: me, newAccountPubkey: ticket.publicKey, lamports, space: TICKET_LEN, programId: PROGRAM }), ix], [ticket]);
}
async function doClaim(ticket: PublicKey) {
  if (!me) return;
  const ix = await M.claim().accountsPartial({ state: ST, reservePda: RESERVE, ticketAccount: ticket, transferSolTo: me, clock: SYSVAR_CLOCK_PUBKEY, systemProgram: SystemProgram.programId }).instruction();
  await sendIxs(`Claim ticket ${short(ticket.toBase58())}`, [ix]);
}
async function doAddLiq() {
  if (!me) return; const l = parse(($("lp-amt") as HTMLInputElement).value, 9);
  if (!l) { status("Enter a SOL amount greater than 0.", "err"); return; }
  await refresh(); if (l + 5_000_000n > bal.sol) { status("Not enough SOL for that deposit (keep about 0.005 SOL for fees).", "err"); return; }
  const ix = await M.addLiquidity(new BN(l.toString())).accountsPartial({ state: ST, lpMint: LP, lpMintAuthority: LP_AUTH, liqPoolMsolLeg: MSOL_LEG, liqPoolSolLegPda: SOL_LEG,
    transferFrom: me, mintTo: ata(me, LP), systemProgram: SystemProgram.programId, tokenProgram: TOKEN_PROGRAM_ID }).instruction();
  await sendIxs(`Add ${fmt(l, 9)} SOL liquidity`, [ataIx(me, LP), ix]);
}
async function doRemoveLiq() {
  if (!me) return; const p = parse(($("wd-pct") as HTMLInputElement).value, 2);
  await refresh();
  if (!p || p > 10_000n) { status("Enter a percent between 0.01 and 100.", "err"); return; }
  if (bal.lp === 0n) { status("You hold no LP tokens yet: add liquidity first.", "err"); return; }
  const lp = (bal.lp * p) / 10_000n; if (lp === 0n) { status("That percent is less than one LP unit.", "err"); return; }
  const ix = await M.removeLiquidity(new BN(lp.toString())).accountsPartial({ state: ST, lpMint: LP, burnFrom: ata(me, LP), burnFromAuthority: me, transferSolTo: me, transferMsolTo: ata(me, MSOL),
    liqPoolSolLegPda: SOL_LEG, liqPoolMsolLeg: MSOL_LEG, liqPoolMsolLegAuthority: LEG_AUTH, systemProgram: SystemProgram.programId, tokenProgram: TOKEN_PROGRAM_ID }).instruction();
  await sendIxs(`Remove ${fmt(p, 2)}% liquidity`, [ataIx(me, MSOL), ix]);
}

// ---------- wallet (Wallet Standard: Phantom, Solflare, Backpack…) ----------
const { get, on } = getWallets();
const solWallets = () => get().filter((w: any) => w.chains.some((c: string) => c.startsWith("solana:")) && w.features["standard:connect"] && (w.features["solana:signTransaction"] || w.features["solana:signAndSendTransaction"]));
function showList() {
  const list = $("wallet-list"); list.innerHTML = ""; list.hidden = false;
  const ws = solWallets();
  if (!ws.length) { list.innerHTML = '<p class="small">No Solana wallet found. Install Phantom or Solflare, switch it to Devnet, then reload.</p>'; return; }
  for (const w of ws) { const b = document.createElement("button"); b.innerHTML = `<img alt="" src="${w.icon}"> ${w.name}`; b.onclick = () => connect(w); list.appendChild(b); }
}
async function connect(w: any) {
  const { accounts } = await w.features["standard:connect"].connect();
  if (!accounts?.length) return;
  wallet = w; account = accounts[0]; me = new PublicKey(account.address);
  $("connect-area").hidden = true; $("account").hidden = false;
  for (const id of ["stake-card", "unstake-card", "tickets-card", "lp-card"]) $(id).hidden = false;
  status(`Connected ${w.name} ${short(me.toBase58())} on Devnet.`); await refresh();
}
on("register", () => { if (!$("wallet-list").hidden) showList(); });
$("connect").onclick = showList;
$("stake-amt").oninput = stakeQuote; $("unstake-amt").oninput = unstakeQuote;
$("stake").onclick = doStake; $("liquid").onclick = doLiquid; $("delayed").onclick = doDelayed; $("add-liq").onclick = doAddLiq; $("remove-liq").onclick = doRemoveLiq;
const link = (id: string, k: string) => { const a = $(id) as HTMLAnchorElement; a.href = EXPLORER(k); a.textContent = short(k); };
link("prog-link", PROGRAM.toBase58()); link("state-link", ST.toBase58()); link("val-link", d.validatorVote);
loadPool().catch((e) => status("Could not read the Marinade state: " + e.message, "err"));
setInterval(() => { if (!busy) refresh().catch(() => {}); }, 20000);
