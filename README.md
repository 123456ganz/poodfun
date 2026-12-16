# Poodfun — Shielded Liquidity. Unbreakable Charts.

**Poodfun (`poodfun.xyz`)** is a privacy-powered **Flap Pool Launch** protocol built on **BNB Smart Chain** for the **BNB Chain Privacy Hackathon** (*Flap — Privacy-Powered Token Launches*).

It solves the three fatal flaws of fair token launches and liquidity crowdfunding simultaneously:
1. **Depositor Wallet & Amount Privacy:** Anyone can crowdfund PancakeSwap V2 liquidity privately without linking their funding wallet or deposit size on-chain. Variable LP deposits are **auto-sliced atomically into uniform Fixed-Denomination Ghost Bearer Notes** (`commitment = keccak256(abi.encode(claimSigner, salt))`) and claimed gradually to **any brand-new fresh stealth wallet** via off-chain **EIP-712 Stealth Tickets** + optional **Gasless Stealth Relayer (`≤ 1%` fee)** + on-chain **`splitNote()`**.
2. **Bonding-Curve Upside + Universal Multi-Pair Coverage (Including RWA Tokenized Stocks):** Fixed `1,000,000,000` (1B) supply (`20%` seeded directly to PancakeSwap V2 Pool with burned LP, `80%` custodied transparently in Flap's **`TokenDockRouter`**). LP Donors receive `750,000,000` (`75%`) priced via a **Shielded Virtual AMM Curve (`x · y = k`, `α = 0.40`)** supporting **Native BNB, USDT, USD1, and Ondo Tokenized Stocks (`TSLAon`, `NVDAon`, `AAPLon`)**.
3. **Liquidity-Guarded Dynamic Vesting (`≤ 2.00%` Synced V2 Pool Depth Anti-Nuke Ceiling) + 2-Phase Auto-Sunset:** Even if a token pumps 1,000× on Day 1 to `$10M+` MCAP and 100% of vesting schedules unlock, **ALL 800M TokenDock tokens** (`750M` donors, `20M` creator, `30M` community) are **strictly capped on-chain at `≤ 2.00%` of live synced V2 Pool token reserves per 24h epoch** (upper-clamped `+25%` against flash-LP inflation, immune to `transfer + skim` and `pancakeCall` flash-swaps, with per-note pro-rata anti-starvation quotas), bounding worst-case simultaneous sell price impact to `≤ ~3.88%`. Trading tax (`4%`: `80%` Vault + `15%` Burn + `5%` Flap Commission) pays `60%` Ghost Angels / `35%` Creator / `5%` Platform until `1.5×` LP principal is recouped, then **automatically sunsets permanently** to `45%` Creator / `50%` Community Pool / `5%` Platform.

---

## Architecture & Flap Pool Launch Integration

All canonical Flap base contracts under `contracts/src/flap/` are kept **100% immutable**:
- `PoodfunGhostLauncherFactory` (`"lf-v1"`, extends `LauncherFactoryBase`): deploys Guardian-upgradeable beacon proxies (`PoodfunGhostLauncher`) via Flap Direct Launch Portal `0x000042108465206185A077Edc3F3fd2b49060000`.
- `PoodfunGhostLauncher` (extends `LauncherBase`): runs the Shielded Virtual Curve (`x · y = k`), auto-sliced Ghost Bearer Notes, failed-launch `refundNote()`, and atomic `launchTaxTokenV2()` with all-in-one automatic fee slots (`80% VAULT` + `20% DEFLATION`, zero manual sliders).
- `PoodfunGhostVaultFactory` (`"pl-v1"`, extends `DirectLaunchVaultFactoryBase`): enforces 1B supply (`200M` V2 Pool / `800M` `TokenDockRouter`), strict `onlyHub` & `launcherFactory` provenance, and universal Native + ERC-20 / Tokenized Stock pair support (`isQuoteTokenSupported() == true`).
- `PoodfunGhostVault` (extends `DirectLaunchVaultBase`, `IStrategy`): custodies the full `800M` reserve in `TokenDockRouter`, tracks Native & ERC-20 balance-delta tax revenue (supporting Flap's zero-value `receive()` ping), enforces the 2-Phase Auto-Sunset boundary at `1.5×`, verifies EIP-712 Stealth Claim & `splitNote()` tickets, and enforces the `≤ 2.00%` V2 pool-depth anti-dump vesting ceiling.

### Repository Structure
- `contracts/src/flap/` — Immutable upstream Flap Pool Launch interfaces & base contracts
- `contracts/src/poodfun/` — `PoodfunGhostMath.sol`, `PoodfunGhostLauncher.sol`, `PoodfunGhostLauncherFactory.sol`, `PoodfunGhostVault.sol`, `PoodfunGhostVaultFactory.sol`
- `contracts/src/testnet/` — Interactive BSC Testnet multi-pair runner (`PoodfunTestnetPortal`, `PoodfunTestnetTokenDock`, `PoodfunV2AmmPool`, `PoodfunTestnetQuoteToken`) executing the exact same Poodfun Launcher & Vault bytecode across `tBNB`, `tUSDT`, `tUSD1`, `tTSLAon`, `tNVDAon`, `tAAPLon`
- `contracts/test/poodfun.test.js` — 7 comprehensive Hardhat security, math, privacy, and anti-dump invariant tests
- `web/` — Next.js 15 + React 19 + Viem + TradingView Lightweight Charts frontend deployed on Cloudflare Workers (`vinext`)

---

## Quick Start

### Contracts (Compile & Test)
```bash
cd contracts
npm install
npx hardhat compile
npx hardhat test
```

### Frontend (Local Dev & Cloudflare Build)
```bash
cd web
npm install
npm run dev
# Production Cloudflare Workers build:
npm run build:vinext
```

---

## License
MIT License — see [LICENSE](./LICENSE).
