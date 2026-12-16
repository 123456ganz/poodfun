'use client';

import { useState } from 'react';
import { CheckCircle2, Loader2, Rocket, Shield, Sparkles } from 'lucide-react';
import { decodeEventLog, parseEther, type Address } from 'viem';
import {
  DEPLOYED,
  QUOTE_TOKENS,
  getConnectedWalletClient,
  isDeployedAddress,
  publicClient,
  safeWriteContract,
  waitForConfirmedReceipt,
  type QuoteTokenInfo,
} from '@/lib/chain';
import { TESTNET_PORTAL_ABI } from '@/lib/abis';
import { encodeLaunchConfigPayload, randomBytes32 } from '@/lib/poodfunCrypto';
import { toUserNotice, type UserNotice } from '@/lib/friendlyErrors';

const PAIR_PRESETS: Record<string, string[]> = {
  tBNB: ['0.002', '0.005', '0.01'],
  tUSDT: ['2000', '5000', '10000'],
  tUSD1: ['2000', '5000', '10000'],
  tTSLAon: ['50', '100', '200'],
  tNVDAon: ['100', '200', '400'],
  tAAPLon: ['50', '100', '200'],
};

const DEFAULT_QUOTE: QuoteTokenInfo = QUOTE_TOKENS[0] || {
  address: '0x0000000000000000000000000000000000000000',
  name: 'Testnet BNB',
  symbol: 'tBNB',
  decimals: 18,
  priceUsd: 600,
  category: 'NATIVE',
  mainnetMirror: '0x0000000000000000000000000000000000000000',
};

export function CreateLaunchView({
  onCreated,
  onAccountSynced,
  onNotify,
}: {
  onCreated: (newLauncher?: Address) => Promise<void>;
  onAccountSynced: (acc: Address) => void;
  onNotify: (n: UserNotice) => void;
}) {
  const [name, setName] = useState('');
  const [symbol, setSymbol] = useState('');
  const [tagline, setTagline] = useState('');
  const [selectedQuote, setSelectedQuote] = useState<QuoteTokenInfo>(DEFAULT_QUOTE);
  const [targetRaiseInput, setTargetRaiseInput] = useState('0.005');
  const [saleDays, setSaleDays] = useState(7);
  const [vestingMode, setVestingMode] = useState<'30d' | '1h'>('30d');
  const [submitting, setSubmitting] = useState(false);

  const portalAddr = DEPLOYED.interactiveTestnet.PoodfunTestnetPortal;
  const launcherFactoryAddr = DEPLOYED.interactiveTestnet.PoodfunGhostLauncherFactory;
  const vaultFactoryAddr = DEPLOYED.interactiveTestnet.PoodfunGhostVaultFactory;
  const isReady =
    isDeployedAddress(portalAddr) &&
    isDeployedAddress(launcherFactoryAddr) &&
    isDeployedAddress(vaultFactoryAddr) &&
    isDeployedAddress(DEPLOYED.deployer);

  function selectPair(q: QuoteTokenInfo) {
    setSelectedQuote(q);
    const presets = PAIR_PRESETS[q.symbol] || ['100'];
    setTargetRaiseInput(presets[1] || presets[0]);
  }

  async function handleDeploy(e: React.FormEvent) {
    e.preventDefault();
    if (!isReady) {
      onNotify({
        tone: 'warning',
        title: 'BSC Testnet contracts pending deployment',
        message: 'Deploy the Poodfun BSC Testnet contracts before launching a new Shielded Pool.',
      });
      return;
    }

    const nameBytes = new TextEncoder().encode(name.trim()).length;
    const symBytes = new TextEncoder().encode(symbol.trim()).length;
    if (!name.trim() || !symbol.trim() || nameBytes > 64 || symBytes > 32) {
      onNotify({
        tone: 'warning',
        title: 'Token identity invalid',
        message: 'Provide a Token Name (<=64 bytes) and Ticker Symbol (<=32 bytes) before deploying.',
      });
      return;
    }

    let targetWei: bigint;
    try {
      targetWei = parseEther(targetRaiseInput.trim());
      if (targetWei < parseEther('0.0001') || targetWei > parseEther('100000000')) {
        onNotify({
          tone: 'warning',
          title: 'Target LP out of range',
          message: `Target LP must be between 0.0001 and 100,000,000 ${selectedQuote.symbol}.`,
        });
        return;
      }
    } catch {
      onNotify({
        tone: 'warning',
        title: 'Invalid Target LP amount',
        message: `Enter a positive decimal amount in ${selectedQuote.symbol}.`,
      });
      return;
    }

    setSubmitting(true);
    try {
      const { walletClient, account } = await getConnectedWalletClient();
      onAccountSynced(account);

      // Read live SALT_LOCK_FEE on-chain with JSON fallback
      let saltFee = BigInt(DEPLOYED.interactiveTestnet.saltLockFeeWei || '100000000000000');
      try {
        saltFee = (await publicClient.readContract({
          address: portalAddr,
          abi: TESTNET_PORTAL_ABI,
          functionName: 'SALT_LOCK_FEE',
        })) as bigint;
      } catch {
        // use manifest fallback
      }

      const salt = randomBytes32();
      const meta = JSON.stringify({
        tagline:
          tagline.trim() ||
          `Shielded ${selectedQuote.symbol} liquidity pool launch with <=2% V2 pool-depth anti-dump protection.`,
        category:
          selectedQuote.category === 'STOCK_RWA'
            ? `RWA Stock · ${selectedQuote.symbol}`
            : selectedQuote.category === 'NATIVE'
              ? 'Native BNB Launch'
              : `Stablecoin · ${selectedQuote.symbol}`,
        accent: selectedQuote.category === 'STOCK_RWA' ? '#38BDF8' : '#10F5A0',
      });

      const payload = encodeLaunchConfigPayload({
        name: name.trim(),
        symbol: symbol.trim().toUpperCase(),
        meta,
        salt,
        quoteToken: selectedQuote.address,
        targetRaise: targetWei,
        saleDuration: BigInt(saleDays * 86400),
        vestingDuration: BigInt(vestingMode === '30d' ? 30 * 86400 : 3600),
        epochDuration: BigInt(vestingMode === '30d' ? 86400 : 300),
        vaultFactory: vaultFactoryAddr,
        platformTreasury: DEPLOYED.deployer as Address,
      });

      const hash = await safeWriteContract({
        walletClient,
        account,
        address: portalAddr,
        abi: TESTNET_PORTAL_ABI,
        functionName: 'newLauncher',
        args: [launcherFactoryAddr, payload],
        value: saltFee,
      });

      const rcpt = await waitForConfirmedReceipt(hash);
      let newLauncher: Address | undefined;
      for (const log of rcpt.logs) {
        if (log.address.toLowerCase() !== portalAddr.toLowerCase()) continue;
        try {
          const dec = decodeEventLog({ abi: TESTNET_PORTAL_ABI, data: log.data, topics: log.topics });
          if (dec.eventName === 'FlapNewLauncherCreated') {
            newLauncher = dec.args.launcher;
          }
        } catch {
          // ignore
        }
      }

      onNotify({
        tone: 'success',
        title: `${name.trim()} ($${symbol.trim().toUpperCase()}) Launcher Deployed`,
        message: 'Your Shielded Virtual Curve Pool Launch is live on BSC Testnet. Ghost Angels can now fund LP.',
      });
      setName('');
      setSymbol('');
      setTagline('');
      await onCreated(newLauncher);
    } catch (err) {
      onNotify(toUserNotice(err, 'Launch deployment failed'));
    } finally {
      setSubmitting(false);
    }
  }

  const targetFloat = Math.max(Number(targetRaiseInput) || 0, 0);
  const targetUsd = targetFloat * selectedQuote.priceUsd;
  const v2OpenMcapUsd = targetUsd * 5;

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      <form onSubmit={handleDeploy} className="lg:col-span-7 poodfun-card rounded-3xl p-6 space-y-5">
        <div className="flex items-start justify-between gap-4 pb-4 border-b border-slate-800/80">
          <div>
            <div className="inline-flex items-center gap-1.5 rounded-full bg-emerald-400/10 border border-emerald-400/25 px-2.5 py-0.5 text-[11px] font-medium text-emerald-300 mb-2">
              <Sparkles className="h-3 w-3" />
              All-in-One Flap Pool Launch · Zero Fee Sliders
            </div>
            <h2 className="text-xl font-bold text-white">Create a Shielded Pool Launch</h2>
            <p className="text-xs text-slate-400 mt-1">
              Fixed 1B supply, 2-phase Auto-Sunset fees, and &le;2% pool-depth anti-dump vesting across ALL 800M
              TokenDock tokens are enforced automatically.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <label htmlFor="poodfun-name" className="text-xs font-medium text-slate-300">
              Token Name
            </label>
            <input
              id="poodfun-name"
              type="text"
              maxLength={48}
              placeholder="e.g. Quantum Mesh"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="poodfun-input w-full rounded-xl px-3.5 py-2.5 text-sm"
            />
          </div>
          <div className="space-y-1.5">
            <label htmlFor="poodfun-symbol" className="text-xs font-medium text-slate-300">
              Ticker Symbol
            </label>
            <input
              id="poodfun-symbol"
              type="text"
              maxLength={12}
              placeholder="e.g. QMESH"
              value={symbol}
              onChange={(e) => setSymbol(e.target.value.toUpperCase())}
              className="poodfun-input w-full rounded-xl px-3.5 py-2.5 text-sm font-mono-num uppercase"
            />
          </div>
        </div>

        <div className="space-y-1.5">
          <label htmlFor="poodfun-tagline" className="text-xs font-medium text-slate-300">
            Project One-Liner
          </label>
          <input
            id="poodfun-tagline"
            type="text"
            maxLength={140}
            placeholder="Describe your protocol or community thesis..."
            value={tagline}
            onChange={(e) => setTagline(e.target.value)}
            className="poodfun-input w-full rounded-xl px-3.5 py-2.5 text-sm"
          />
        </div>

        <div className="space-y-2">
          <span className="text-xs font-medium text-slate-300 block">
            Liquidity Quote Pair (All Flap Pairs + Ondo Tokenized Stocks)
          </span>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
            {QUOTE_TOKENS.map((q) => {
              const active = selectedQuote.symbol === q.symbol;
              const isStock = q.category === 'STOCK_RWA';
              return (
                <button
                  key={q.symbol}
                  type="button"
                  onClick={() => selectPair(q)}
                  className={`rounded-2xl border p-3 text-left transition ${
                    active
                      ? 'border-emerald-400/55 bg-emerald-400/12 shadow-[0_0_24px_-12px_rgba(16,245,160,0.6)]'
                      : 'border-slate-800 bg-slate-950/55 hover:border-slate-700'
                  }`}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-sm font-semibold text-white">{q.symbol}</span>
                    <span
                      className={`text-[9px] font-medium px-1.5 py-0.5 rounded-full ${
                        isStock
                          ? 'bg-sky-400/15 text-sky-300'
                          : q.category === 'NATIVE'
                            ? 'bg-emerald-400/15 text-emerald-300'
                            : 'bg-teal-400/15 text-teal-200'
                      }`}
                    >
                      {isStock ? 'STOCK' : q.category === 'NATIVE' ? 'NATIVE' : 'USD'}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-400 truncate mt-0.5">~${q.priceUsd}</p>
                </button>
              );
            })}
          </div>
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <label htmlFor="poodfun-target" className="text-xs font-medium text-slate-300">
              Target LP Seed ({selectedQuote.symbol})
            </label>
            <span className="font-mono-num text-xs text-slate-400">
              &asymp; ${targetUsd.toLocaleString('en-US', { maximumFractionDigits: 2 })} LP &rarr; $
              {v2OpenMcapUsd.toLocaleString('en-US', { maximumFractionDigits: 2 })} V2 Open FDV
            </span>
          </div>
          <div className="flex items-center gap-2">
            <input
              id="poodfun-target"
              type="text"
              value={targetRaiseInput}
              onChange={(e) => setTargetRaiseInput(e.target.value)}
              className="poodfun-input flex-1 rounded-xl px-3.5 py-2.5 text-sm font-mono-num"
            />
            {(PAIR_PRESETS[selectedQuote.symbol] || ['50', '100']).map((preset) => (
              <button
                key={preset}
                type="button"
                onClick={() => setTargetRaiseInput(preset)}
                className="rounded-xl border border-slate-800 bg-slate-900 px-3 py-2.5 font-mono-num text-xs text-slate-300 hover:border-emerald-400/40 hover:text-emerald-200 transition"
              >
                {preset}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <span className="text-xs font-medium text-slate-300 block">Fundraising Window</span>
            <div className="grid grid-cols-3 gap-2">
              {[1, 7, 14].map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => setSaleDays(d)}
                  className={`rounded-xl border py-2 text-xs font-medium transition ${
                    saleDays === d
                      ? 'border-emerald-400/50 bg-emerald-400/12 text-emerald-200'
                      : 'border-slate-800 bg-slate-950/60 text-slate-400 hover:text-white'
                  }`}
                >
                  {d}d
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-1.5">
            <span className="text-xs font-medium text-slate-300 block">Vesting Horizon</span>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setVestingMode('30d')}
                className={`rounded-xl border py-2 text-xs font-medium transition ${
                  vestingMode === '30d'
                    ? 'border-emerald-400/50 bg-emerald-400/12 text-emerald-200'
                    : 'border-slate-800 bg-slate-950/60 text-slate-400 hover:text-white'
                }`}
              >
                30d Standard (24h Epoch)
              </button>
              <button
                type="button"
                onClick={() => setVestingMode('1h')}
                className={`rounded-xl border py-2 text-xs font-medium transition ${
                  vestingMode === '1h'
                    ? 'border-sky-400/50 bg-sky-400/12 text-sky-200'
                    : 'border-slate-800 bg-slate-950/60 text-slate-400 hover:text-white'
                }`}
              >
                1h Fast Demo (5m Scaled)
              </button>
            </div>
          </div>
        </div>

        <button
          type="submit"
          disabled={submitting || !isReady}
          className="poodfun-btn-primary w-full rounded-2xl py-3.5 text-sm inline-flex items-center justify-center gap-2"
        >
          {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Rocket className="h-4 w-4" />}
          {!isReady
            ? 'Awaiting BSC Testnet Deployment'
            : submitting
              ? 'Deploying Shielded Pool Launcher…'
              : 'Deploy Shielded Pool (0.0001 tBNB Salt Lock)'}
        </button>
      </form>

      <aside className="lg:col-span-5 space-y-4">
        <div className="poodfun-card rounded-3xl p-6 space-y-4">
          <div className="flex items-center gap-2 text-emerald-300 text-xs font-semibold uppercase tracking-wider">
            <Shield className="h-4 w-4" />
            Immutable Poodfun Launch Blueprint
          </div>

          <div className="space-y-2.5 text-xs">
            <p className="text-slate-400 font-medium">Fixed 1,000,000,000 Token Supply Allocation</p>
            {[
              ['200,000,000 (20%)', 'PancakeSwap V2 Liquidity Pool (LP permanently burned)', 'text-sky-300'],
              ['750,000,000 (75%)', 'Shielded Virtual Curve LP Donors (TokenDock · Guarded)', 'text-emerald-300'],
              ['20,000,000 (2%)', 'Creator Linear Vesting (TokenDock · Guarded)', 'text-slate-200'],
              ['30,000,000 (3%)', 'Community & Holder Rewards (TokenDock · Guarded)', 'text-slate-200'],
            ].map(([amt, desc, cls]) => (
              <div
                key={amt}
                className="flex items-start justify-between gap-3 rounded-xl bg-slate-950/65 border border-slate-800/75 px-3 py-2.5"
              >
                <span className="text-slate-400 leading-snug">{desc}</span>
                <span className={`font-mono-num font-semibold shrink-0 ${cls}`}>{amt}</span>
              </div>
            ))}
          </div>

          <div className="pt-3 border-t border-slate-800/80 space-y-2.5 text-xs">
            <p className="text-slate-400 font-medium">All-in-One Automatic 4% Trading Tax Engine</p>
            <div className="rounded-2xl bg-emerald-950/30 border border-emerald-400/20 p-3.5 space-y-1.5">
              <p className="font-semibold text-emerald-200">Phase 1 · Until 1.5× LP Principal Recouped</p>
              <p className="text-slate-300 leading-relaxed">
                80% of trading tax routes into <span className="font-mono-num text-white">PoodfunGhostVault</span>{' '}
                (60% Ghost Angels · 35% Creator · 5% Platform) + 15% Burn + 5% Flap Commission.
              </p>
            </div>
            <div className="rounded-2xl bg-sky-950/30 border border-sky-400/20 p-3.5 space-y-1.5">
              <p className="font-semibold text-sky-200">Phase 2 · Auto-Sunset (Permanent after 1.5×)</p>
              <p className="text-slate-300 leading-relaxed">
                Once LP donors recoup 1.5×, Ghost Angel tax share drops to 0% automatically: 45% Creator · 50%
                Community Pool · 5% Platform forever.
              </p>
            </div>
          </div>

          <ul className="pt-2 space-y-2 text-[11px] text-slate-300">
            {[
              'Auto-slices variable deposits into uniform 5% fixed-denomination Ghost Bearer Notes',
              'ALL 800M TokenDock tokens strictly throttled <= 2.00%/24h of synced V2 pool depth',
              'Per-note pro-rata quota prevents whale starvation + EIP-712 Stealth Claims & splitNote()',
            ].map((pt) => (
              <li key={pt} className="flex items-start gap-2">
                <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400 shrink-0 mt-0.5" />
                <span>{pt}</span>
              </li>
            ))}
          </ul>
        </div>
      </aside>
    </div>
  );
}
