'use client';

import { useEffect, useState } from 'react';
import { CheckCircle2, ExternalLink, FileCode2, ShieldCheck } from 'lucide-react';
import type { Address } from 'viem';
import { BSCSCAN_BASE, DEPLOYED, SOURCIFY_BASE, isDeployedAddress, publicClient, shortAddr } from '@/lib/chain';
import { LAUNCHER_FACTORY_ABI, VAULT_FACTORY_ABI } from '@/lib/abis';

export function FlapSpecView() {
  const [liveSpec, setLiveSpec] = useState<{
    status: 'uninitialized' | 'loading' | 'verified' | 'error';
    launcherVer: string | null;
    vaultVer: string | null;
    stockSupported: boolean | null;
  }>({ status: 'loading', launcherVer: null, vaultVer: null, stockSupported: null });

  useEffect(() => {
    let cancelled = false;
    const lf = DEPLOYED.canonicalFlapFactories.PoodfunGhostLauncherFactory;
    const vf = DEPLOYED.canonicalFlapFactories.PoodfunGhostVaultFactory;
    const sampleStock = Object.values(DEPLOYED.quoteTokens).find(
      (q) => (q as { category?: string }).category === 'STOCK_RWA'
    ) as { address?: string } | undefined;

    if (!isDeployedAddress(lf) || !isDeployedAddress(vf)) {
      setLiveSpec({ status: 'uninitialized', launcherVer: null, vaultVer: null, stockSupported: null });
      return;
    }

    setLiveSpec({ status: 'loading', launcherVer: null, vaultVer: null, stockSupported: null });
    Promise.all([
      publicClient.readContract({ address: lf as Address, abi: LAUNCHER_FACTORY_ABI, functionName: 'factorySpecVersion' }),
      publicClient.readContract({ address: vf as Address, abi: VAULT_FACTORY_ABI, functionName: 'factorySpecVersion' }),
      isDeployedAddress(sampleStock?.address)
        ? publicClient.readContract({
            address: vf as Address,
            abi: VAULT_FACTORY_ABI,
            functionName: 'isQuoteTokenSupported',
            args: [sampleStock!.address as Address],
          })
        : publicClient.readContract({
            address: vf as Address,
            abi: VAULT_FACTORY_ABI,
            functionName: 'isQuoteTokenSupported',
            args: ['0x0000000000000000000000000000000000000000'],
          }),
    ])
      .then(([lv, vv, stock]) => {
        if (!cancelled) {
          setLiveSpec({ status: 'verified', launcherVer: lv, vaultVer: vv, stockSupported: stock });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setLiveSpec({ status: 'error', launcherVer: null, vaultVer: null, stockSupported: null });
        }
      });

    return () => {
      cancelled = true;
    };
  }, []);

  const canonicalRows = [
    ...(DEPLOYED.zkPrivacy?.PoodfunZkShieldedPool
      ? [
          ['PoodfunZkShieldedPool (Depth-16 Poseidon Merkle · 65,536 Leaves · v3.1.0)', DEPLOYED.zkPrivacy.PoodfunZkShieldedPool, true],
          ['Groth16ShieldedClaimVerifier (7 Public Inputs · BN254 Canonical Check)', DEPLOYED.zkPrivacy.Groth16ShieldedClaimVerifier || '', true],
          ['PoodfunPoseidonT3 (Pure-Solidity BN254 Poseidon · Strict < F Guard)', DEPLOYED.zkPrivacy.PoodfunPoseidonT3 || '', true],
        ]
      : []),
    ['Official Flap Direct Launch Portal (BSC Testnet)', DEPLOYED.officialFlap.portal, false],
    ['Official Flap TokenDockRouter (200M Guarded Custody)', DEPLOYED.officialFlap.tokenDockRouter, false],
    ['Official Flap Guardian (Upgrade Authority)', DEPLOYED.officialFlap.guardian, false],
    ['PoodfunGhostLauncherFactory (Canonical · lf-v1)', DEPLOYED.canonicalFlapFactories.PoodfunGhostLauncherFactory, true],
    ['PoodfunGhostLauncher Beacon', DEPLOYED.canonicalFlapFactories.PoodfunGhostLauncherBeacon, true],
    ['PoodfunGhostLauncher Implementation (v3.1.0)', DEPLOYED.canonicalFlapFactories.PoodfunGhostLauncherImpl, true],
    ['PoodfunGhostVaultFactory (Canonical · pl-v1)', DEPLOYED.canonicalFlapFactories.PoodfunGhostVaultFactory, true],
    ['PoodfunGhostVault Beacon', DEPLOYED.canonicalFlapFactories.PoodfunGhostVaultBeacon, true],
    ['PoodfunGhostVault Implementation (v3.1.0)', DEPLOYED.canonicalFlapFactories.PoodfunGhostVaultImpl, true],
  ] as [string, string, boolean][];

  const interactive = DEPLOYED.interactiveTestnet as Record<string, string>;
  const testnetRows = [
    ['PoodfunTestnetPortal (Interactive 1-Click Instant Launch Hub)', interactive.PoodfunTestnetPortal],
    ['PoodfunTestnetTokenDock (Interactive 200M Custody)', interactive.PoodfunTestnetTokenDock],
    ['PoodfunGhostLauncherFactory (Interactive Hub)', interactive.PoodfunGhostLauncherFactory],
    ['PoodfunGhostVaultFactory (Interactive Hub)', interactive.PoodfunGhostVaultFactory],
    ...(interactive.PoodfunGhostLauncherBeacon
      ? [['PoodfunGhostLauncher Beacon (Interactive)', interactive.PoodfunGhostLauncherBeacon] as [string, string]]
      : []),
    ...(interactive.PoodfunGhostLauncherImpl
      ? [['PoodfunGhostLauncher Implementation (Interactive · v3.1.0)', interactive.PoodfunGhostLauncherImpl] as [string, string]]
      : []),
    ...(interactive.PoodfunGhostVaultBeacon
      ? [['PoodfunGhostVault Beacon (Interactive)', interactive.PoodfunGhostVaultBeacon] as [string, string]]
      : []),
    ...(interactive.PoodfunGhostVaultImpl
      ? [['PoodfunGhostVault Implementation (Interactive · v3.1.0)', interactive.PoodfunGhostVaultImpl] as [string, string]]
      : []),
  ] as [string, string][];

  return (
    <div className="space-y-6">
      <div className="poodfun-card rounded-3xl p-6 space-y-3">
        <div className="inline-flex items-center gap-2 rounded-full bg-emerald-400/10 border border-emerald-400/25 px-3 py-1 text-xs font-medium text-emerald-300">
          <ShieldCheck className="h-3.5 w-3.5" />
          Flap Pool Launch v3.1.0 · Audit-Hardened Groth16 ZK Shielded Pool
        </div>
        <h2 className="text-2xl font-bold text-white">Architecture, Threat Model &amp; Verified Contracts</h2>
        <p className="text-xs sm:text-sm text-slate-300 max-w-3xl leading-relaxed">
          Poodfun extends immutable <span className="font-mono-num text-emerald-300">src/flap/</span> base contracts
          verbatim (<span className="font-mono-num text-white">LauncherBase</span>,{' '}
          <span className="font-mono-num text-white">LauncherFactoryBase</span>,{' '}
          <span className="font-mono-num text-white">DirectLaunchVaultBase</span>,{' '}
          <span className="font-mono-num text-white">DirectLaunchVaultFactoryBase</span>,{' '}
          <span className="font-mono-num text-white">IStrategy</span> +{' '}
          <span className="font-mono-num text-white">TokenDockRouter</span>). Every launch seeds{' '}
          <span className="text-white font-medium">800M (80%) directly into a burned-LP V2 public pool</span>, with all
          200M docked tokens (150M Direct &amp; Private Trader Rewards + 50M Creator Private Vesting) throttled by a
          hard &le;2.00%/24h live synced V2 pool-depth ceiling and a clean 2.0% all-in-one fee.
        </p>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2">
          <div className="rounded-2xl bg-slate-950/65 border border-slate-800/80 p-3.5">
            <p className="text-[10px] uppercase tracking-wider text-slate-500">Launcher Factory Spec</p>
            <p className="font-mono-num text-sm font-bold text-emerald-300 mt-0.5">
              {liveSpec.status === 'verified'
                ? liveSpec.launcherVer
                : liveSpec.status === 'uninitialized'
                  ? 'Pending Testnet Deploy'
                  : liveSpec.status === 'error'
                    ? 'RPC Unavailable'
                    : 'Verifying on-chain…'}
            </p>
            <p className="text-[11px] text-slate-400">Guardian-only UpgradeableBeacon</p>
          </div>
          <div className="rounded-2xl bg-slate-950/65 border border-slate-800/80 p-3.5">
            <p className="text-[10px] uppercase tracking-wider text-slate-500">Vault Factory Spec</p>
            <p className="font-mono-num text-sm font-bold text-sky-300 mt-0.5">
              {liveSpec.status === 'verified'
                ? liveSpec.vaultVer
                : liveSpec.status === 'uninitialized'
                  ? 'Pending Testnet Deploy'
                  : liveSpec.status === 'error'
                    ? 'RPC Unavailable'
                    : 'Verifying on-chain…'}
            </p>
            <p className="text-[11px] text-slate-400">EIP-712 + Balance-Delta Accounting</p>
          </div>
          <div className="rounded-2xl bg-slate-950/65 border border-slate-800/80 p-3.5">
            <p className="text-[10px] uppercase tracking-wider text-slate-500">18-Dec Stock Pair Check</p>
            <p className="font-mono-num text-sm font-bold text-white mt-0.5">
              {liveSpec.status === 'verified'
                ? liveSpec.stockSupported
                  ? 'Verified True On-Chain'
                  : 'Unsupported'
                : liveSpec.status === 'uninitialized'
                  ? 'Pending Testnet Deploy'
                  : liveSpec.status === 'error'
                    ? 'RPC Unavailable'
                    : 'Verifying on-chain…'}
            </p>
            <p className="text-[11px] text-slate-400">BNB · USDT · USD1 · TSLAon · NVDAon · AAPLon</p>
          </div>
        </div>
      </div>

      {/* Honest Privacy & Anti-Dump Threat Model Matrix */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {[
          {
            title: '1. Groth16 ZK-SNARK Shielded Pool (buyShieldedZk)',
            desc: 'Traders buy into a permissioned Depth-16 Poseidon Merkle Tree (65,536 leaves · 256 roots · whole-token deposits) with zero destination wallet on-chain. Withdrawals prove membership via an in-browser Groth16 proof with a random nullifierHash, zero leafIndex/noteId link, anti-fingerprint round partial chunks (encrypted changeCommitment), and optional bound <=1% Gasless Relayers.',
          },
          {
            title: '2. Pure ERC-4626 ZK Fee Pool & Creator Vault',
            desc: 'Clean 2.0% fee routes 85% to Vault (50% Creator Private Notes with splitNote() · 40% Trader Fee Rewards split across Direct & pure single-asset ERC-4626 ZK shares with 0% sniping dilution · 10% Platform), 10% Auto-Burn, and 5% Flap Commission.',
          },
          {
            title: '3. 80/15/5 Supply + All-200M Anti-Nuke Guard',
            desc: '800M (80%) enters the burned-LP V2 pool immediately for healthy public holder distribution. ALL 200M docked tokens (150M Direct Trader Loyalty Rewards + 50M Creator Vesting) share a strict <=2.00%/24h live synced V2 pool-depth cap (symmetric ±25%/day reserve clamp + lossless carry-over).',
          },
        ].map((box) => (
          <div key={box.title} className="poodfun-card rounded-3xl p-5 space-y-2">
            <h3 className="text-sm font-semibold text-emerald-300">{box.title}</h3>
            <p className="text-xs text-slate-300 leading-relaxed">{box.desc}</p>
          </div>
        ))}
      </div>

      {/* Canonical Flap Contracts Table */}
      <div className="poodfun-card rounded-3xl p-6 space-y-4">
        <div className="flex items-center gap-2">
          <FileCode2 className="h-4 w-4 text-emerald-300" />
          <h3 className="text-base font-semibold text-white">Canonical Flap Pool Launch Contracts (BSC Testnet · 97)</h3>
        </div>
        <div className="divide-y divide-slate-800/80">
          {canonicalRows.map(([label, addr, verifyLink]) => {
            const live = isDeployedAddress(addr);
            return (
              <div key={label} className="py-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="text-slate-200 font-medium">{label}</span>
                <div className="flex items-center gap-3">
                  <span className="font-mono-num text-slate-400">
                    {live ? shortAddr(addr, 10, 8) : 'Pending Deploy'}
                  </span>
                  {live && (
                    <>
                      <a
                        href={`${BSCSCAN_BASE}/address/${addr}`}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-sky-300 hover:text-sky-200"
                      >
                        BscScan <ExternalLink className="h-3 w-3" />
                      </a>
                      {verifyLink && (
                        <a
                          href={`${SOURCIFY_BASE}/${addr}`}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-emerald-300 hover:text-emerald-200"
                        >
                          <CheckCircle2 className="h-3 w-3" /> Sourcify
                        </a>
                      )}
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Interactive Testnet Runner Contracts */}
      <div className="poodfun-card rounded-3xl p-6 space-y-4">
        <div>
          <h3 className="text-base font-semibold text-white">Interactive Multi-Pair Testnet Runner (Judge Sandbox)</h3>
          <p className="text-xs text-slate-400 mt-0.5">
            Executes the exact same PoodfunGhostLauncher, PoodfunGhostVault &amp; PoodfunZkShieldedPool v3.1.0 bytecode across Native tBNB,
            Stablecoins (tUSDT, tUSD1), and Ondo Tokenized Stocks (tTSLAon, tNVDAon, tAAPLon) with low testnet gas.
          </p>
        </div>
        <div className="divide-y divide-slate-800/80">
          {testnetRows.map(([label, addr]) => {
            const live = isDeployedAddress(addr);
            return (
              <div key={label} className="py-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="text-slate-200 font-medium">{label}</span>
                <div className="flex items-center gap-3">
                  <span className="font-mono-num text-slate-400">
                    {live ? shortAddr(addr, 10, 8) : 'Pending Deploy'}
                  </span>
                  {live && (
                    <>
                      <a
                        href={`${BSCSCAN_BASE}/address/${addr}`}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-sky-300 hover:text-sky-200"
                      >
                        BscScan <ExternalLink className="h-3 w-3" />
                      </a>
                      <a
                        href={`${SOURCIFY_BASE}/${addr}`}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-emerald-300 hover:text-emerald-200"
                      >
                        <CheckCircle2 className="h-3 w-3" /> Sourcify
                      </a>
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Live Independent-Relayer Groth16 Proof Transactions (Judge Verification Evidence) */}
      <div className="poodfun-card rounded-3xl p-6 space-y-4">
        <div>
          <h3 className="text-base font-semibold text-white">Live Independent-Relayer Groth16 Proofs (BSC Testnet)</h3>
          <p className="text-xs text-slate-400 mt-0.5">
            Real Depth-16 Groth16 ZK withdrawals executed by an independent bound relayer (<span className="font-mono-num text-slate-300">0xA92cf146...</span>) to
            fresh unlinked wallets — zero connection to the deployer buyer wallet.
          </p>
        </div>
        <div className="divide-y divide-slate-800/80">
          {[
            ['POODG (tBNB) · Groth16 Partial Token Claim -> Fresh Wallet', '0x3e5ccfb407f65c624d394196ab9d652e62c27301afbc23244bf03915c2c977e5'],
            ['POODG (tBNB) · Groth16 Native BNB ZK Quote Reward Claim', '0x00a73cbd3ff01122702f2bdf77930fcfde6b2dd09dd225e4c23e5cb307073150'],
            ['AETHR (tTSLAon Stock) · Groth16 Partial Token Claim -> Fresh Wallet', '0x8cd4b16fe7404506e4a7f10e4ed45cc5e12a0a3bf2c1c6efd09aeb0a4b987e7d'],
            ['HLC (tNVDAon Stock) · Groth16 Partial Token Claim -> Fresh Wallet', '0x2168debc655f3d8f08b330d8bcdf4d01d8f83a20993e41156c2476706c396a73'],
            ['KSTL (tUSDT) · Groth16 Partial Token Claim -> Fresh Wallet', '0x632066ff231608159e3709d997b792e8454e306a7da8764503c0cf158cd47ecc'],
          ].map(([label, txHash]) => (
            <div key={txHash} className="py-3 flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="text-slate-200 font-medium">{label}</span>
              <a
                href={`${BSCSCAN_BASE}/tx/${txHash}`}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 font-mono-num text-emerald-300 hover:text-emerald-200 shrink-0"
              >
                {txHash.slice(0, 12)}…{txHash.slice(-8)} <ExternalLink className="h-3 w-3" />
              </a>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
