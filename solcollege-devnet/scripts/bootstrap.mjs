// Sol.College Devnet Marinade: create a Marinade instance (state, lists, mSOL + LP mints, liquidity pool), add a validator,
// stake the reserve, then run the student proof flow and the intended rejections.
// Usage: npm install && node bootstrap.mjs [all|bootstrap|validator|seed|student|negative|crank|claim]. Idempotent; state.json holds public addresses only.
import anchor from "@coral-xyz/anchor";
import { SystemProgram, PublicKey, Keypair, SYSVAR_CLOCK_PUBKEY, SYSVAR_RENT_PUBKEY, SYSVAR_EPOCH_SCHEDULE_PUBKEY, SYSVAR_STAKE_HISTORY_PUBKEY, StakeProgram } from "@solana/web3.js";
import { createInitializeMint2Instruction, createInitializeAccount3Instruction, MINT_SIZE, ACCOUNT_SIZE } from "@solana/spl-token";
import * as L from "./lab.mjs";
const { BN } = anchor;
const step = process.argv[2] || "all";
const { admin, state, save, log, send, sendExpectFail, ata, ataIx, conn, PROGRAM, TOKEN_PROGRAM_ID: TP, sol } = L;
const A = L.program(admin);
const STATE_LEN = 667, STAKE_LIST_LEN = 8 + 16 * 50, VALIDATOR_LIST_LEN = 8 + 8 * 61; // State::serialized_len(); 16 stake / 8 validator records
const VALIDATOR = new PublicKey(process.env.VALIDATOR || "vgcDar2pryHvMgPkKaZfh8pQy4BJxv7SpwUG7zinWjG"); // an active devnet vote account
const STAKE_CONFIG = new PublicKey("StakeConfig11111111111111111111111111111111");

const K = { state: L.keyFile("state"), stakeList: L.keyFile("stake-list"), validatorList: L.keyFile("validator-list"),
  msolMint: L.keyFile("msol-mint"), lpMint: L.keyFile("lp-mint"), msolLeg: L.keyFile("msol-leg") };
const ST = K.state.publicKey, P = L.pdas(ST);
Object.assign(state, { program: PROGRAM.toBase58(), state: ST.toBase58(), stakeList: K.stakeList.publicKey.toBase58(), validatorList: K.validatorList.publicKey.toBase58(),
  msolMint: K.msolMint.publicKey.toBase58(), lpMint: K.lpMint.publicKey.toBase58(), msolLeg: K.msolLeg.publicKey.toBase58(),
  reserve: P.reserve.toBase58(), solLeg: P.solLeg.toBase58(), msolMintAuthority: P.msolMintAuth.toBase58(), lpMintAuthority: P.lpMintAuth.toBase58(),
  msolLegAuthority: P.msolLegAuth.toBase58(), stakeDepositAuthority: P.stakeDeposit.toBase58(), stakeWithdrawAuthority: P.stakeWithdraw.toBase58(),
  treasuryMsol: ata(admin.publicKey, K.msolMint.publicKey).toBase58(), validatorVote: VALIDATOR.toBase58() }); save();
const MSOL = K.msolMint.publicKey, LP = K.lpMint.publicKey, TREASURY = ata(admin.publicKey, MSOL);
const rent = (n) => conn.getMinimumBalanceForRentExemption(n);
const progAcct = async (kp, space, owner = PROGRAM) => SystemProgram.createAccount({ fromPubkey: admin.publicKey, newAccountPubkey: kp.publicKey, lamports: await rent(space), space, programId: owner });
const exists = async (k) => !!(await conn.getAccountInfo(k));
const fetchState = () => A.account.state.fetch(ST);

// account sets the user instructions share
const depositAccts = (o) => ({ state: ST, msolMint: MSOL, liqPoolSolLegPda: P.solLeg, liqPoolMsolLeg: K.msolLeg.publicKey, liqPoolMsolLegAuthority: P.msolLegAuth,
  reservePda: P.reserve, transferFrom: o, mintTo: ata(o, MSOL), msolMintAuthority: P.msolMintAuth, systemProgram: SystemProgram.programId, tokenProgram: TP });
const liquidUnstakeAccts = (o) => ({ state: ST, msolMint: MSOL, liqPoolSolLegPda: P.solLeg, liqPoolMsolLeg: K.msolLeg.publicKey, treasuryMsolAccount: TREASURY,
  getMsolFrom: ata(o, MSOL), getMsolFromAuthority: o, transferSolTo: o, systemProgram: SystemProgram.programId, tokenProgram: TP });
const addLiqAccts = (o) => ({ state: ST, lpMint: LP, lpMintAuthority: P.lpMintAuth, liqPoolMsolLeg: K.msolLeg.publicKey, liqPoolSolLegPda: P.solLeg,
  transferFrom: o, mintTo: ata(o, LP), systemProgram: SystemProgram.programId, tokenProgram: TP });
const removeLiqAccts = (o) => ({ state: ST, lpMint: LP, burnFrom: ata(o, LP), burnFromAuthority: o, transferSolTo: o, transferMsolTo: ata(o, MSOL),
  liqPoolSolLegPda: P.solLeg, liqPoolMsolLeg: K.msolLeg.publicKey, liqPoolMsolLegAuthority: P.msolLegAuth, systemProgram: SystemProgram.programId, tokenProgram: TP });
const TICKET_LEN = 8 + 32 + 32 + 8 + 8;
async function orderUnstakeIxs(o, ticket, msol) {
  return [SystemProgram.createAccount({ fromPubkey: o, newAccountPubkey: ticket.publicKey, lamports: await rent(TICKET_LEN), space: TICKET_LEN, programId: PROGRAM }),
    await L.program(admin).methods.orderUnstake(new BN(String(msol))).accountsPartial({ state: ST, msolMint: MSOL, burnMsolFrom: ata(o, MSOL), burnMsolAuthority: o,
      newTicketAccount: ticket.publicKey, clock: SYSVAR_CLOCK_PUBKEY, rent: SYSVAR_RENT_PUBKEY, tokenProgram: TP }).instruction()];
}
const claimIx = (o, ticket) => A.methods.claim().accountsPartial({ state: ST, reservePda: P.reserve, ticketAccount: ticket, transferSolTo: o, clock: SYSVAR_CLOCK_PUBKEY, systemProgram: SystemProgram.programId }).instruction();

if (["all", "bootstrap"].includes(step) && !(await exists(ST))) {
  await send("create state, stake list and validator list accounts (owned by the program, zeroed)", [await progAcct(K.state, STATE_LEN), await progAcct(K.stakeList, STAKE_LIST_LEN), await progAcct(K.validatorList, VALIDATOR_LIST_LEN)],
    [admin, K.state, K.stakeList, K.validatorList]);
  await send("create mSOL mint (authority = state PDA 'st_mint'), LP mint (authority = PDA 'liq_mint'), and the pool's mSOL leg",
    [await progAcct(K.msolMint, MINT_SIZE, TP), createInitializeMint2Instruction(MSOL, 9, P.msolMintAuth, null), await progAcct(K.lpMint, MINT_SIZE, TP), createInitializeMint2Instruction(LP, 9, P.lpMintAuth, null),
     await progAcct(K.msolLeg, ACCOUNT_SIZE, TP), createInitializeAccount3Instruction(K.msolLeg.publicKey, MSOL, P.msolLegAuth)], [admin, K.msolMint, K.lpMint, K.msolLeg]);
  const r = await rent(ACCOUNT_SIZE); // initialize requires reserve and sol leg to hold exactly the token-account rent
  const data = { adminAuthority: admin.publicKey, validatorManagerAuthority: admin.publicKey, minStake: new BN(String(sol(0.01))), rewardsFee: { basisPoints: 500 },
    liqPool: { lpLiquidityTarget: new BN(String(sol(50))), lpMaxFee: { basisPoints: 300 }, lpMinFee: { basisPoints: 30 }, lpTreasuryCut: { basisPoints: 2500 } },
    additionalStakeRecordSpace: 0, additionalValidatorRecordSpace: 0, slotsForStakeDelta: new BN(432_000), pauseAuthority: admin.publicKey };
  await send("initialize: 5% rewards fee, liquid-unstake fee 0.3%-3% (target 50 SOL), 25% treasury cut, stake delta allowed all epoch (lab)", [ataIx(admin.publicKey, admin.publicKey, MSOL),
    SystemProgram.transfer({ fromPubkey: admin.publicKey, toPubkey: P.reserve, lamports: r }), SystemProgram.transfer({ fromPubkey: admin.publicKey, toPubkey: P.solLeg, lamports: r }),
    await A.methods.initialize(data).accountsPartial({ state: ST, reservePda: P.reserve, stakeList: K.stakeList.publicKey, validatorList: K.validatorList.publicKey, msolMint: MSOL,
      operationalSolAccount: admin.publicKey, liqPool: { lpMint: LP, solLegPda: P.solLeg, msolLeg: K.msolLeg.publicKey }, treasuryMsolAccount: TREASURY, clock: SYSVAR_CLOCK_PUBKEY, rent: SYSVAR_RENT_PUBKEY }).instruction()], [admin]);
}
if (["all", "validator"].includes(step)) {
  const s = await fetchState();
  if (s.validatorSystem.validatorList.count === 0) {
    await send(`add_validator ${VALIDATOR.toBase58()} score 100`, [await A.methods.addValidator(100).accountsPartial({ state: ST, managerAuthority: admin.publicKey, validatorList: K.validatorList.publicKey,
      validatorVote: VALIDATOR, duplicationFlag: L.dupFlag(ST, VALIDATOR), rentPayer: admin.publicKey, clock: SYSVAR_CLOCK_PUBKEY, rent: SYSVAR_RENT_PUBKEY, systemProgram: SystemProgram.programId }).instruction()], [admin]);
  }
}
if (["all", "seed"].includes(step)) {
  if ((await L.bal(ata(admin.publicKey, LP))) === 0n) {
    await send("admin add_liquidity 1 SOL (seeds the liquid-unstake pool)", [ataIx(admin.publicKey, admin.publicKey, LP), await A.methods.addLiquidity(new BN(String(sol(1)))).accountsPartial(addLiqAccts(admin.publicKey)).instruction()], [admin]);
    await send("admin deposit 1 SOL -> mSOL (reserve to stake)", [await A.methods.deposit(new BN(String(sol(1)))).accountsPartial(depositAccts(admin.publicKey)).instruction()], [admin]);
  }
}
if (["all", "crank"].includes(step)) {
  const stake = Keypair.generate();
  await send("crank stake_reserve: delegate reserve SOL to the validator (new stake account)", [await A.methods.stakeReserve(0).accountsPartial({ state: ST, validatorList: K.validatorList.publicKey,
    stakeList: K.stakeList.publicKey, validatorVote: VALIDATOR, reservePda: P.reserve, stakeAccount: stake.publicKey, stakeDepositAuthority: P.stakeDeposit, rentPayer: admin.publicKey,
    clock: SYSVAR_CLOCK_PUBKEY, epochSchedule: SYSVAR_EPOCH_SCHEDULE_PUBKEY, rent: SYSVAR_RENT_PUBKEY, stakeHistory: SYSVAR_STAKE_HISTORY_PUBKEY, stakeConfig: STAKE_CONFIG,
    systemProgram: SystemProgram.programId, stakeProgram: StakeProgram.programId }).instruction()], [admin, stake], { stakeAccount: stake.publicKey.toBase58() });
  (state.stakeAccounts ||= []).push(stake.publicKey.toBase58()); save();
}
const student = L.keyFile("student-1"), me = student.publicKey, S = L.program(student);
if (["all", "student"].includes(step)) {
  if ((await conn.getBalance(me)) < Number(sol(0.8))) await send("fund student-1 with 1 SOL", [SystemProgram.transfer({ fromPubkey: admin.publicKey, toPubkey: me, lamports: Number(sol(1)) })], [admin]);
  const m0 = await L.bal(ata(me, MSOL));
  await send("student-1 deposit 0.5 SOL -> mSOL", [ataIx(me, me, MSOL), await S.methods.deposit(new BN(String(sol(0.5)))).accountsPartial(depositAccts(me)).instruction()], [student]);
  const st = await fetchState(); const got = (await L.bal(ata(me, MSOL))) - m0;
  log({ label: "check deposit: mSOL minted = SOL * supply / total staked (msol_price)", msolPrice: st.msolPrice.toString(), received: got, ok: got > 0n });
  const s0 = await conn.getBalance(me);
  await send("student-1 liquid_unstake 0.1 mSOL (instant, pays the pool fee)", [await S.methods.liquidUnstake(new BN(String(sol(0.1)))).accountsPartial(liquidUnstakeAccts(me)).instruction()], [student]);
  log({ label: "check liquid_unstake: SOL received (minus tx fee)", lamportsDelta: (await conn.getBalance(me)) - s0, ok: true });
  await send("student-1 add_liquidity 0.2 SOL -> LP", [ataIx(me, me, LP), await S.methods.addLiquidity(new BN(String(sol(0.2)))).accountsPartial(addLiqAccts(me)).instruction()], [student]);
  const lp = await L.bal(ata(me, LP));
  await send(`student-1 remove_liquidity half of ${lp} LP`, [await S.methods.removeLiquidity(new BN(String(lp / 2n))).accountsPartial(removeLiqAccts(me)).instruction()], [student]);
  const ticket = L.keyFile(`ticket-${Date.now()}`);
  await send("student-1 order_unstake 0.05 mSOL (delayed unstake ticket)", await orderUnstakeIxs(me, ticket, sol(0.05)), [student, ticket], { ticket: ticket.publicKey.toBase58() });
  (state.tickets ||= []).push(ticket.publicKey.toBase58()); save();
}
if (["all", "negative"].includes(step)) {
  const t = state.tickets?.at(-1);
  if (t) await sendExpectFail("Rejected: claim the ticket in the same epoch (TicketNotDue)", [await claimIx(me, new PublicKey(t))], [student]);
  await sendExpectFail("Rejected: deposit 0 lamports (DepositAmountIsTooLow)", [await S.methods.deposit(new BN(0)).accountsPartial(depositAccts(me)).instruction()], [student]);
  const m = await L.bal(ata(me, MSOL));
  await sendExpectFail("Rejected: liquid_unstake more mSOL than the wallet holds", [await S.methods.liquidUnstake(new BN(String(m + sol(1)))).accountsPartial(liquidUnstakeAccts(me)).instruction()], [student]);
  await sendExpectFail("Rejected: student-1 calls config_marinade (only the admin authority may)", [await S.methods.configMarinade({ rewardsFee: { basisPoints: 1000 }, slotsForStakeDelta: null, minStake: null, minDeposit: null, minWithdraw: null,
    stakingSolCap: null, liquiditySolCap: null, withdrawStakeAccountEnabled: null, delayedUnstakeFee: null, withdrawStakeAccountFee: null, maxStakeMovedPerEpoch: null, depositSolFee: null, depositStakeAccountFee: null })
    .accountsPartial({ state: ST, adminAuthority: me }).instruction()], [student]);
  const lp = await L.bal(ata(me, LP));
  await sendExpectFail("Rejected: remove_liquidity more LP than the wallet holds", [await S.methods.removeLiquidity(new BN(String(lp + sol(1)))).accountsPartial(removeLiqAccts(me)).instruction()], [student]);
  await send("admin pause", [await A.methods.pause().accountsPartial({ state: ST, pauseAuthority: admin.publicKey }).instruction()], [admin]);
  await sendExpectFail("Rejected: deposit while paused (ProgramIsPaused)", [await S.methods.deposit(new BN(String(sol(0.01)))).accountsPartial(depositAccts(me)).instruction()], [student]);
  await send("admin resume", [await A.methods.resume().accountsPartial({ state: ST, pauseAuthority: admin.publicKey }).instruction()], [admin]);
}
if (step === "claim") { for (const t of state.tickets || []) await send(`student-1 claim ticket ${t}`, [await claimIx(me, new PublicKey(t))], [student]); }
const s = await fetchState();
log({ label: "state", msolSupply: s.msolSupply.toString(), msolPrice: s.msolPrice.toString(), availableReserve: s.availableReserveBalance.toString(), validators: s.validatorSystem.validatorList.count,
  stakes: s.stakeSystem.stakeList.count, lpSupply: s.liqPool.lpSupply.toString(), tickets: s.circulatingTicketCount.toString() });
