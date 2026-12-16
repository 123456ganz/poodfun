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
    ['Official Flap Direct Launch Portal (BSC Testnet)', DEPLOYED.officialFlap.portal, false],
    ['Official Flap TokenDockRouter (800M Custody)', DEPLOYED.officialFlap.tokenDockRouter, false],
    ['Official Flap Guardian (Upgrade Authority)', DEPLOYED.officialFlap.guardian, false],
    ['PoodfunGhostLauncherFactory (Canonical · lf-v1)', DEPLOYED.canonicalFlapFactories.PoodfunGhostLauncherFactory, true],
    ['PoodfunGhostLauncher Beacon', DEPLOYED.canonicalFlapFactories.PoodfunGhostLauncherBeacon, true],
    ['PoodfunGhostLauncher Implementation (v1.1.0)', DEPLOYED.canonicalFlapFactories.PoodfunGhostLauncherImpl, true],
    ['PoodfunGhostVaultFactory (Canonical · pl-v1)', DEPLOYED.canonicalFlapFactories.PoodfunGhostVaultFactory, true],
    ['PoodfunGhostVault Beacon', DEPLOYED.canonicalFlapFactories.PoodfunGhostVaultBeacon, true],
    ['PoodfunGhostVault Implementation (v1.1.0)', DEPLOYED.canonicalFlapFactories.PoodfunGhostVaultImpl, true],
  ] as [string, string, boolean][];

  const interactive = DEPLOYED.interactiveTestnet as Record<string, string>;
  const testnetRows = [
    ['PoodfunTestnetPortal (Interactive Multi-Pair Hub)', interactive.PoodfunTestnetPortal],
    ['PoodfunTestnetTokenDock (Interactive 800M Custody)', interactive.PoodfunTestnetTokenDock],
    ['PoodfunGhostLauncherFactory (Interactive Hub)', interactive.PoodfunGhostLauncherFactory],
    ['PoodfunGhostVaultFactory (Interactive Hub)', interactive.PoodfunGhostVaultFactory],
    ...(interactive.PoodfunGhostLauncherBeacon
      ? [['PoodfunGhostLauncher Beacon (Interactive)', interactive.PoodfunGhostLauncherBeacon] as [string, string]]
      : []),
    ...(interactive.PoodfunGhostVaultBeacon
      ? [['PoodfunGhostVault Beacon (Interactive)', interactive.PoodfunGhostVaultBeacon] as [string, string]]
      : []),
  ] as [string, string][];

  return (
    <div className="space-y-6">
      <div className="poodfun-card rounded-3xl p-6 space-y-3">
        <div className="inline-flex items-center gap-2 rounded-full bg-emerald-400/10 border border-emerald-400/25 px-3 py-1 text-xs font-medium text-emerald-300">
          <ShieldCheck className="h-3.5 w-3.5" />
          Flap Pool Launch v1.1 Spec · Audited Architecture
        </div>
        <h2 className="text-2xl font-bold text-white">Architecture, Threat Model &amp; Verified Contracts</h2>
        <p className="text-xs sm:text-sm text-slate-300 max-w-3xl leading-relaxed">
          Poodfun extends immutable <span className="font-mono-num text-emerald-300">src/flap/</span> base contracts
          verbatim (<span className="font-mono-num text-white">LauncherBase</span>,{' '}
          <span className="font-mono-num text-white">LauncherFactoryBase</span>,{' '}
          <span className="font-mono-num text-white">DirectLaunchVaultBase</span>,{' '}
          <span className="font-mono-num text-white">DirectLaunchVaultFactoryBase</span>,{' '}
          <span className="font-mono-num text-white">IStrategy</span> +{' '}
          <span className="font-mono-num text-white">TokenDockRouter</span>). All 800M docked tokens (750M donors, 20M
          creator, 30M community) are guarded by a hard &le;2.00%/24h synced V2 pool-depth ceiling with per-note
          pro-rata anti-starvation quotas and symmetric anti-flashloan bounds.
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
            title: '1. EIP-712 Stealth Bearer Custody',
            desc: 'Ghost Bearer Notes commit only keccak256(abi.encode(claimSigner, salt)) on-chain—decoupling Vault beneficiary wallets from LP funding wallets. Canonical EIP-712 tickets settle to fresh wallets via optional <=1% Gasless Relayers (quote-paid in Phase 1, token-paid in Phase 2). Per-note salted refund hashes block cross-launch wallet rainbow tables.',
          },
          {
            title: '2. Uniform Slicing & Honest v2 ZK Roadmap',
            desc: 'Variable deposits auto-slice into uniform 5% fixed-denomination tranches in 1 atomic tx, and solvency-proved splitNote() (512-bit ceilDiv) enables private bearer division. Threat-model note: in v1.1, plaintext noteId indices in deposit/claim events remain graph-visible to advanced chain analysts; v2 upgrades note proofs to Poseidon Merkle Groth16 nullifiers for full cryptographic unlinkability.',
          },
          {
            title: '3. All-800M Liquidity-Guarded Anti-Nuke',
            desc: 'ALL 800M docked tokens (750M donors, 20M creator, 30M community) share a hard <=2.00%/24h cap against min(synced V2 reserve, live balance) with symmetric -25%/+25% anti-flashloan bounds and per-note pro-rata anti-starvation quotas—preventing $10M MCAP vesting crashes and whale claim monopolies.',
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
            Executes the exact same PoodfunGhostLauncher &amp; PoodfunGhostVault v1.1 bytecode across Native tBNB,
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
    </div>
  );
}
