# Poodfun (`poodfun.xyz`) — Groth16 ZK-SNARK Shielded Launchpad on Flap Pool Launch

**Poodfun (`v3.1.0` — Audit-Hardened)** is a privacy-powered token launchpad natively extending **Flap Pool Launch** on **BNB Smart Chain**, built for the **BNB Chain Privacy Hackathon** (*Flap — Privacy-Powered Token Launches*).

Poodfun combines **instant fair PancakeSwap V2 liquidity**, **real zero-knowledge (Groth16) shielded token & reward accumulation**, **multi-pair RWA Stock liquidity**, and **unbreakable liquidity-guarded vesting** into one cohesive 1-click launch flow:

1. **1-Click Instant V2 Launch (Fixed 1B Supply · 80 / 15 / 5):**
   - **`800,000,000` (80%)** enters a PancakeSwap-style V2 public pool immediately with **100% LP tokens burned permanently** — zero presale bottleneck, zero insider supply monopoly from block 1.
   - **`150,000,000` (15%)** locked transparently in Flap's **`TokenDockRouter`** for **Direct Trader Loyalty Rewards** (lossless MasterChef accounting anchored on the first qualifying buy).
   - **`50,000,000` (5%)** locked in **`TokenDockRouter`** for **Creator Private Vesting** behind EIP-712 Ghost Bearer Notes.
2. **True Unlinkable Groth16 ZK-SNARK Shielded Pool (Depth-16 Poseidon Merkle Tree):**
   - Traders toggle **`ZK Private (Groth16)`** in the terminal to call `buyShieldedZk(quoteIn, minOut, tokenSecretHash, rewardSecretHash)`.
   - Purchases quantize deposits into clean **whole-token buckets (`1 ether` units)** — eliminating 18-decimal AMM wei-dust fingerprinting — and insert Poseidon commitments into a permissioned **Depth-16 Merkle Tree (`65,536` leaves, `256`-root ring buffer)**.
   - Later, the user's browser generates a **real Groth16 ZK-SNARK proof (~0.6s via `snarkjs` WASM)** to withdraw clean round chunks to **ANY brand-new Fresh Wallet B** with **zero `leafIndex`, zero `noteId`, and zero Wallet A link** on-chain, rolling remaining value back into an encrypted on-chain `changeCommitment`.
   - Supports **Bound Gasless Relayers (`<= 1%` fee cap)** with zero-secret **Relayer Proof JSON export** so Wallet A never needs to submit Wallet B's claim transaction, while on-chain checks strictly block open-relayer MEV fee theft.
3. **Clean 2.0% All-in-One Fee Engine + Pure Single-Asset ERC-4626 Anti-Snipe ZK Rewards:**
   - Every trade charges a fixed **`2.0%`** fee: **`85%` On-Chain Vault** (`50%` Creator Private Ghost Notes with `splitNote()`, `40%` Trader Quote Fee Rewards, `10%` Platform), **`10%` Permanent Auto-Burn**, and **`5%` Flap Commission**.
   - ZK buyers receive **pure single-asset ERC-4626 Quote Fee shares** (`VIRTUAL_SHARES = 1e6`, `VIRTUAL_ASSETS = 1e6`, proportional `totalZkVolume` burn on claim) — mathematically immune to late-entrant sniping, dust-share draining, or dual-asset token dilution.
4. **All-200M Liquidity-Guarded Anti-Dump Vesting (`<= 2.00% / 24h` + Symmetric `±25%/day` Clamp):**
   - ALL `200M` non-pool tokens (`150M` Trader Loyalty + `50M` Creator Vesting) share a hard global release cap of **`<= 2.00%` of live synced V2 pool token reserves per 24h epoch**, clamped symmetrically at **`±25%/day`** scaled by `epochDuration / 1 days` to defeat both flash-loan reserve inflation and flash-buy DoS starvation — bounding worst-case single-epoch sell impact to **`<= ~3.88%`** even at `$10M+` MCAP.
5. **Universal Multi-Pair + Ondo Tokenized RWA Stock Pairs:**
   - Natively whitelists **Native BNB**, **Stablecoins (`USDT`, `USD1`)**, and **18-decimal Ondo Tokenized Stocks (`TSLAon`, `NVDAon`, `AAPLon`)** on-chain in `PoodfunGhostVaultFactory`.

---

## Cryptographic & ZK Circuit Specification (`v3.1.0`)

| Parameter | Specification |
|---|---|
| **Circuit** | `circuits/shielded_claim.circom` (`PoodfunShieldedClaim(16)`) |
| **Proof System** | Groth16 over BN254 (`12,659` R1CS constraints, `pot14`) |
| **Hash Function** | Poseidon(2) over BN254 scalar field (`PoodfunPoseidonT3.sol` with strict `< F` guard) |
| **Merkle Tree** | Depth-16 (`65,536` leaves), `256`-root history, nothing-up-my-sleeve `ZERO_VALUE = keccak256("poodfun.zk.shielded.v3.zero") % SNARK_FIELD` |
| **Domain Separation** | `domain = keccak256(abi.encode(chainId, zkPool, assetOrVault, kind)) % SNARK_FIELD` (`kind = 1` Token, `kind = 2` Vault Quote Reward) |
| **Leaf Formula** | `secretHash = Poseidon(secret, nullifier)` → `leaf = Poseidon(Poseidon(secretHash, noteAmount), domain)` |
| **Nullifier** | `nullifierHash = Poseidon(nullifier, domain)` (reveals zero information about `leafIndex`) |
| **Public Inputs (7)** | `[root, nullifierHash, domain, withdrawAmount, changeCommitment, recipient, relayerAndFee]` |
| **Circuit Guards** | Non-zero `secret`/`nullifier`; non-zero distinct `changeSecret`/`changeNullifier` when `changeAmount > 0`; `Num2Bits(120)` conservation (`noteAmount == withdrawAmount + changeAmount`, `withdrawAmount > 0`); `Num2Bits(160)` `recipient`; `Num2Bits(176)` `relayerAndFee` |
| **On-Chain Verifier** | `Groth16ShieldedClaimVerifier.sol` with canonical BN254 base-field check (`pAy < q`) against proof malleability |
| **Anti-Spam Merkle Gate** | Only vaults & tokens registered by authorized `PoodfunGhostVaultFactory` instances can insert leaves (`>= 1 ether` whole-token minimum); duplicate `secretHash` per domain rejected |

### Honest Threat Model & Testnet Ceremony Disclosure
- **What is hidden on-chain:** The cryptographic link between buyer **Wallet A** and holder/claimer **Wallet B**. On-chain claims reveal only a random `nullifierHash`, fresh `recipient` Wallet B, a round `withdrawAmount`, and an encrypted `changeCommitment`.
- **Public L1 boundary:** On BNB Smart Chain, Wallet A's initial shielded deposit into `PoodfunZkShieldedPool` is visible on-chain. Strong unlinkability requires claiming round chunks to a fresh **Wallet B** via an **independent relayer** (supported directly via our zero-secret Relayer Proof JSON export) once multiple notes share the Merkle pool.
- **Trusted Setup Disclosure (Testnet Prototype):** For this BSC Testnet hackathon prototype, Phase 2 proving keys (`shielded_claim_final.zkey`) were generated using multi-round local contributions finalized with a public random beacon (`snarkjs zkey beacon`), with all intermediate `_0000`/`_0001` files deleted. Prior to any Mainnet deployment, a public **Hermez Perpetual Powers of Tau + Multi-Party Phase 2 MPC ceremony** will be conducted.

---

## Flap Pool Launch Architecture (`contracts/src/flap/` 100% Immutable)

All official Flap base contracts under `contracts/src/flap/` are preserved verbatim without modification:
- **`PoodfunGhostLauncherFactory`** (`"lf-v1"`, extends `LauncherFactoryBase`): deploys Guardian-upgradeable beacon proxies (`PoodfunGhostLauncher`) compatible with Flap Direct Launch Portal `0x000042108465206185A077Edc3F3fd2b49060000`.
- **`PoodfunGhostLauncher`** (extends `LauncherBase`): enforces `creator || hub` access on `contributeShielded()`, adds `zkPool` to `exemptAddrs`, executes atomic `launchTaxTokenV2()` (`800M` V2 Pool + `200M` TokenDock + `2.0%` immutable fee slots), and supports EIP-712 `refundExpired()` after `saleDeadline`.
- **`PoodfunGhostVaultFactory`** (`"pl-v1"`, extends `DirectLaunchVaultFactoryBase`): enforces 1B supply (`800M` Pool / `200M` `TokenDockRouter`), automatically registers each launched `(token, vault)` on `PoodfunZkShieldedPool`, and supports Native BNB + 18-decimal ERC-20 / Ondo Stock pairs (`isQuoteTokenSupported() == true`).
- **`PoodfunGhostVault`** (extends `DirectLaunchVaultBase`, `IStrategy`): custodies `200M` in `TokenDockRouter`, tracks Native & ERC-20 balance-delta quote fees with 2300-gas-safe `receive()`, separates **Pure Single-Asset ERC-4626 ZK Quote Rewards** from **150M Direct Trader Loyalty Rewards**, verifies EIP-712 Creator Ghost Note claims & `splitNote()`, supports Guardian push fallback on `claimPlatform()`, and enforces the symmetric `±25%/day` `<= 2.00%/24h` V2 pool-depth vesting ceiling.

---

## Live BSC Testnet Deployment (`chainId: 97` · `v3.1.0` · **30/30 Sourcify `exact_match`**)

Every contract below is deployed live on BSC Testnet and **100% verified (`exact_match`) on Sourcify**:

### Core ZK & Flap Pool Launch Contracts
| Contract | BSC Testnet Address | Links |
|---|---|---|
| `PoodfunZkShieldedPool` (Depth-16 · 65,536 leaves) | `0xb6d15C9395e84fFcBE6550976d6A558e998fB037` | [BscScan](https://testnet.bscscan.com/address/0xb6d15C9395e84fFcBE6550976d6A558e998fB037) · [Sourcify](https://repo.sourcify.dev/97/0xb6d15C9395e84fFcBE6550976d6A558e998fB037) |
| `Groth16ShieldedClaimVerifier` (BN254 Canonical) | `0x1A6DB5F2fb3774410fba23C6df09bECc67ECd576` | [BscScan](https://testnet.bscscan.com/address/0x1A6DB5F2fb3774410fba23C6df09bECc67ECd576) · [Sourcify](https://repo.sourcify.dev/97/0x1A6DB5F2fb3774410fba23C6df09bECc67ECd576) |
| `PoodfunPoseidonT3` (`< F` Strict Guard) | `0xEE5217dCC470b738fF31665F1c4E55157baC9334` | [BscScan](https://testnet.bscscan.com/address/0xEE5217dCC470b738fF31665F1c4E55157baC9334) · [Sourcify](https://repo.sourcify.dev/97/0xEE5217dCC470b738fF31665F1c4E55157baC9334) |
| `PoodfunGhostLauncherFactory` (Canonical `lf-v1`) | `0x44CeDc276b946e666421338F460348c52142CbB8` | [BscScan](https://testnet.bscscan.com/address/0x44CeDc276b946e666421338F460348c52142CbB8) · [Sourcify](https://repo.sourcify.dev/97/0x44CeDc276b946e666421338F460348c52142CbB8) |
| `PoodfunGhostVaultFactory` (Canonical `pl-v1`) | `0xb1384e762709212A35d020279d623F5F4A788728` | [BscScan](https://testnet.bscscan.com/address/0xb1384e762709212A35d020279d623F5F4A788728) · [Sourcify](https://repo.sourcify.dev/97/0xb1384e762709212A35d020279d623F5F4A788728) |
| `PoodfunTestnetPortal` (Interactive Hub) | `0xa3b7a07ABa239d6bc1D25C35A4E07f27A05Af946` | [BscScan](https://testnet.bscscan.com/address/0xa3b7a07ABa239d6bc1D25C35A4E07f27A05Af946) · [Sourcify](https://repo.sourcify.dev/97/0xa3b7a07ABa239d6bc1D25C35A4E07f27A05Af946) |
| `PoodfunTestnetTokenDock` (200M Custody) | `0x1a74AD9FB6e5515F24A53dA6F7E8e19528cD708a` | [BscScan](https://testnet.bscscan.com/address/0x1a74AD9FB6e5515F24A53dA6F7E8e19528cD708a) · [Sourcify](https://repo.sourcify.dev/97/0x1a74AD9FB6e5515F24A53dA6F7E8e19528cD708a) |

### Seeded Flagship Launches & Live Independent-Relayer Groth16 Proof Transactions
| Token | Quote Pair | Token Contract | Live Independent-Relayer Groth16 Claim TX |
|---|---|---|---|
| **POODG** (`Poodfun Genesis`) | `tBNB` (Native) | `0x98196cC2841f346229e3209C870fdAeddB45EC39` | [Token Partial Claim](https://testnet.bscscan.com/tx/0x3e5ccfb407f65c624d394196ab9d652e62c27301afbc23244bf03915c2c977e5) · [Native BNB ZK Reward Claim](https://testnet.bscscan.com/tx/0x00a73cbd3ff01122702f2bdf77930fcfde6b2dd09dd225e4c23e5cb307073150) |
| **AETHR** (`Aether Robotics`) | `tTSLAon` (Ondo Stock) | `0x94182A1209c421eB25E4C055B14f9470EDd66667` | [Token Partial Claim](https://testnet.bscscan.com/tx/0x8cd4b16fe7404506e4a7f10e4ed45cc5e12a0a3bf2c1c6efd09aeb0a4b987e7d) |
| **HLC** (`Helios Compute`) | `tNVDAon` (Ondo Stock) | `0x4D1486B38D38f2831e1BD97F7F92461dE29531bf` | [Token Partial Claim](https://testnet.bscscan.com/tx/0x2168debc655f3d8f08b330d8bcdf4d01d8f83a20993e41156c2476706c396a73) |
| **KSTL** (`Kestrel AI`) | `tUSDT` (1h Demo Vesting) | `0x4E098F19AC39E55A584e134972673d7D4ffC2579` | [Token Partial Claim](https://testnet.bscscan.com/tx/0x632066ff231608159e3709d997b792e8454e306a7da8764503c0cf158cd47ecc) |

Full deployment manifest (`30` verified addresses including beacons, implementations, quote faucets, and V2 pools): [`contracts/deployments/bscTestnet.json`](./contracts/deployments/bscTestnet.json).

---

## Repository Structure

- `circuits/` — Circom 2.1.6 circuit (`shielded_claim.circom`), deterministic Solidity Poseidon generator (`scripts/gen-poseidon-sol.mjs`), and Phase 2 + beacon build pipeline (`scripts/build-circuit.mjs`)
- `contracts/src/flap/` — Immutable upstream Flap Pool Launch interfaces & base contracts
- `contracts/src/poodfun/` — `PoodfunGhostMath.sol`, `PoodfunGhostLauncher.sol`, `PoodfunGhostLauncherFactory.sol`, `PoodfunGhostVault.sol`, `PoodfunGhostVaultFactory.sol`, and `zk/` (`PoodfunPoseidonT3.sol`, `Groth16ShieldedClaimVerifier.sol`, `PoodfunZkShieldedPool.sol`)
- `contracts/src/testnet/` — Interactive BSC Testnet multi-pair runner (`PoodfunTestnetPortal`, `PoodfunTestnetTokenDock`, `PoodfunV2AmmPool`, `PoodfunTestnetQuoteToken`)
- `contracts/test/poodfun.test.js` — 7 adversarial Hardhat test suites covering Groth16 proofs, Merkle spam protection, dust/quantization guards, MEV open-relayer prevention, BN254 malleability checks, ERC-4626 anti-snipe invariants, symmetric `±25%` vesting clamp, native BNB settlement, and EIP-712 `refundExpired()`
- `contracts/test/flap-portal.fork.test.js` — **12/12 Live Fork Tests (`6/6` BSC Mainnet `56` + `6/6` BSC Testnet `97`, zero mocked Portal calls)** directly exercising the official Flap Direct Launch Portal (`0x000042108465206185A077Edc3F3fd2b49060000`), `TokenDockRouter` (`0x000048E8...`), `0x7777` vanity `launchTaxTokenV2()`, real PancakeSwap V2 swaps, live Flap `TaxProcessor.dispatch()`, EIP-712 stealth claims, Depth-16 Groth16 ZK partial claims, and exclusive Flap Guardian beacon upgrades
- `web/` — Next.js 15 + React 19 + Viem + TradingView Lightweight Charts + in-browser `snarkjs` Groth16 prover (`web/public/zk/`) + Cloudflare D1 permanent indexer & 1-Click Gasless Relayer (`/api/relayer/*`), deployed via Cloudflare Workers (`vinext`)

---

## Quick Start

### 1. Rebuild ZK Circuit & Verifier (Optional — artifacts pre-bundled in `web/public/zk/`)
```bash
cd circuits
npm install
npm run build
```

### 2. Compile & Run All Smart Contract & Live Flap Portal Fork Tests (19/19 Passing)
```bash
cd contracts
npm install
npx hardhat compile

# 7/7 Offline Adversarial Unit & Groth16 Circuit Tests
npm test

# 6/6 Live BSC Mainnet (chainId 56) Flap Portal Fork Tests (zero mocks — Portal 0x00004210... + TokenDockRouter + PancakeSwap V2)
npm run test:fork:bsc

# 6/6 Live BSC Testnet (chainId 97) Flap Portal Fork Tests (exercises Sourcify-verified canonical factories 0x44CeDc... & 0xb1384e...)
npm run test:fork:bsctest
```

**Live Fork Verification Results (`contracts/test/flap-portal.fork.test.js` — Zero Mocked Portal Calls):**
- **BSC Mainnet (`56` · Portal `v1.3.1`):** `6/6 PASS` — verifies paused gate rejection, ProxyAdmin owner enablement, `Portal.newLauncher()` v1 JSON event parity, `0x7777` vanity `launchTaxTokenV2()` (`800M` PancakeSwap V2 + `200M` live `TokenDockRouter`), real V2 swaps + `TaxProcessor.dispatch()` BNB arrival into `PoodfunGhostVault`, gasless EIP-712 Stealth Claim + Depth-16 Groth16 partial withdrawal on the real `0x7777` Flap TaxToken, Ondo RWA stock support (`TSLAon`, `NVDAon`, `AAPLon`), and live Mainnet Guardian (`0x9e27098d...`) upgrade authority.
- **BSC Testnet (`97` · Portal `v1.3.0`):** `6/6 PASS` — exercises our already-deployed, Sourcify `exact_match` canonical factories (`0x44CeDc276b946e666421338F460348c52142CbB8` & `0xb1384e762709212A35d020279d623F5F4A788728`) end-to-end against the live BSC Testnet Flap Portal (`0x00004210...`) and Guardian (`0x00004d58...`).

### 3. Deploy & Verify on BSC Testnet
```bash
cd contracts
npx hardhat run scripts/deploy-bsc-testnet.js --network bscTestnet
node scripts/verify-sourcify.js
```

### 4. Run Frontend Locally or Build for Cloudflare Workers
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
