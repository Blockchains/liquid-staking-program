# Sol.College devnet lab: Marinade liquid staking

This branch (`sol-college-devnet`) is a fork of [marinade-finance/liquid-staking-program](https://github.com/marinade-finance/liquid-staking-program) used by the lesson at https://sol.college/explore/marinade/ and the app at https://sol.college/dapps/marinade/.

The program code is upstream. The only program change is one **off-by-default** Cargo feature, `solcollege-devnet`, that swaps in this deployment's program id (`programs/marinade-finance/src/lib.rs`). Admin, operator and fee keys are passed to `initialize`, so nothing else is hardcoded.

| | |
|---|---|
| Network | Solana devnet only |
| Program | `2TxjisCZWZTD2puV7TW9f1y33vC36MmAD2sAMyVsGK6j` |
| State | `F5XM3QKYBsrs8fpEPcLr9TfExa4RoZ83f6YFwmfaN1U6` |
| mSOL mint | `HVH7ZqguCxM1RmeoxTXz6hSSMgvF5FPX7dxXMycDGbCh` |
| LP mint | `GsLgG7nvyxaaY1FLdBaHfxG3muQYBAouEprDs2kxZg9F` |
| Validator | `vgcDar2pryHvMgPkKaZfh8pQy4BJxv7SpwUG7zinWjG` |

All public addresses are in `scripts/state.json` and `app/src/deployment.json`.

## Build (SBPF v3)

Devnet rejects new SBPF v0–v2 programs since SIMD-0500, so build for v3 with platform-tools v1.54:

```sh
cargo-build-sbf --tools-version v1.54 --arch v3 --features solcollege-devnet   # Solana CLI 3.1.10
# -> target/deploy/marinade_finance.so (802,944 bytes)
solana program deploy target/deploy/marinade_finance.so --program-id <keypair> -u devnet
```

IDL (`solcollege-devnet/idl.json`, 29 instructions): `anchor idl build -- --features solcollege-devnet` (Anchor 0.31.1).

## Scripts (`scripts/`)

`npm install`, then `node bootstrap.mjs <step>`:

- `bootstrap`: create the state, stake list, validator list and mints, then `initialize` (5% rewards fee, liquid-unstake fee 0.3–3% with a 50 SOL target, 25% treasury cut).
- `validator`: `add_validator`.
- `seed`: admin `add_liquidity` 1 SOL plus `deposit` 1 SOL.
- `crank`: `stake_reserve`.
- `student`: deposit, liquid_unstake, add/remove liquidity and order_unstake from a fresh student wallet.
- `negative`: six intended rejections (claim too early, deposit 0, unstake/remove more than held, non-admin config, deposit while paused).
- `claim`: claim the open tickets once they are due.

Keys live in `~/.config/solcollege-marinade/` and are never committed; the deployer/admin is `~/.config/solana/id.json`. Every transaction is logged to `scripts/logs/marinade-YYYY-MM-DD.jsonl` (public keys and signatures only).

## App (`app/`)

Vite + TypeScript, `npm install && npm run build` (base `/dapps/marinade/`). Wallets connect through Wallet Standard; instructions are built from the IDL with `@coral-xyz/anchor`, and quotes reuse the program's own share maths (`calc.rs`, `State::msol_to_sol`, `LiqPool::linear_fee`) and the Clock sysvar for ticket timing.
