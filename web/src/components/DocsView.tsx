'use client';

import { useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  BookOpen,
  CheckCircle2,
  Coins,
  Compass,
  FileCode2,
  KeyRound,
  Lock,
  Shield,
  ShieldCheck,
  Sparkles,
  Zap,
} from 'lucide-react';
import { FlapSpecView } from './FlapSpecView';
import { QuoteLogo } from './QuoteLogo';
import { QUOTE_TOKENS, shortAddr } from '@/lib/chain';

type DocSection = 'overview' | 'privacy' | 'howto' | 'tokenomics' | 'security' | 'contracts';

const DOC_TABS: { id: DocSection; label: string; subtitle: string; icon: React.ReactNode }[] = [
  {
    id: 'overview',
    label: '1-Mode Launch Guide',
    subtitle: '80% V2 Pool, comparison & quote pairs',
    icon: <Zap className="h-4 w-4" />,
  },
  {
    id: 'privacy',
    label: 'Groth16 ZK Privacy Spec',
    subtitle: 'Depth-16 Poseidon, Nullifiers & Relayers',
    icon: <Shield className="h-4 w-4" />,
  },
  {
    id: 'howto',
    label: 'User & Relayer Playbook',
    subtitle: 'Step-by-step Buyer, Creator & OpSec guide',
    icon: <Compass className="h-4 w-4" />,
  },
  {
    id: 'tokenomics',
    label: 'Tokenomics & Anti-Dump',
    subtitle: '80/15/5 supply, 2% fee, ERC-4626 & ≤2%/24h',
    icon: <Coins className="h-4 w-4" />,
  },
  {
    id: 'security',
    label: 'Audit & Threat Model',
    subtitle: 'v3.1.0 hardening & honest L1 disclosures',
    icon: <ShieldCheck className="h-4 w-4" />,
  },
  {
    id: 'contracts',
    label: 'Flap Spec & Contracts',
    subtitle: '30/30 Sourcify verified + live ZK TXs',
    icon: <FileCode2 className="h-4 w-4" />,
  },
];

export function DocsView() {
  const [section, setSection] = useState<DocSection>('overview');

  return (
    <div className="space-y-5">
      {/* Docs Hero Banner */}
      <section className="poodfun-overview-banner rounded-[20px] px-5 sm:px-7 py-5 sm:py-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-2 max-w-2xl">
          <div className="inline-flex items-center gap-1.5 rounded-full bg-[#52e3be]/14 border border-[#52e3be]/30 px-2.5 py-0.5 text-[11px] font-medium text-[#9af4d8]">
            <BookOpen className="h-3 w-3" />
            Poodfun Protocol Documentation · Audit-Hardened Groth16 ZK v3.1.0
          </div>
          <h1 className="text-2xl sm:text-[32px] font-semibold tracking-[-0.04em] text-[#f7f9ff] leading-tight">
            Shielded Liquidity. Unbreakable Charts.
          </h1>
          <p className="text-[13px] text-[#bcc6dc] leading-relaxed">
            Complete technical reference, cryptographic specification, economic invariants, and operational security
            playbook for Poodfun&apos;s Privacy-Powered Launchpad built natively on{' '}
            <span className="text-[#f7f9ff] font-medium">Flap Pool Launch</span> &amp; BNB Smart Chain.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <span className="rounded-full bg-[#48dfa8]/14 border border-[#48dfa8]/30 px-3 py-1 font-mono-num text-[11px] font-semibold text-[#9af4d8] whitespace-nowrap">
            Groth16 ZK · Depth-16 Poseidon
          </span>
          <span className="rounded-full bg-[#5cc8f5]/14 border border-[#5cc8f5]/30 px-3 py-1 font-mono-num text-[11px] font-semibold text-[#7dd3fc] whitespace-nowrap">
            Flap lf-v1 &amp; pl-v1
          </span>
          <span className="rounded-full bg-[#fbbf24]/14 border border-[#fbbf24]/30 px-3 py-1 font-mono-num text-[11px] font-semibold text-[#fde68a] whitespace-nowrap">
            30/30 Sourcify Verified
          </span>
        </div>
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Left Docs Sidebar */}
        <aside className="lg:col-span-3 poodfun-card rounded-[18px] p-2.5 space-y-1 lg:sticky lg:top-[84px]">
          {DOC_TABS.map((t) => {
            const active = section === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setSection(t.id)}
                className={`w-full rounded-xl px-3.5 py-3 text-left transition-colors flex items-start gap-2.5 ${
                  active
                    ? 'bg-[#52e3be]/12 border border-[#52e3be]/35 text-[#f7f9ff]'
                    : 'border border-transparent text-[#8391ae] hover:bg-white/[0.03] hover:text-[#f7f9ff]'
                }`}
              >
                <span className={`mt-0.5 shrink-0 ${active ? 'text-[#52e3be]' : 'text-[#8391ae]'}`}>{t.icon}</span>
                <span className="min-w-0">
                  <span className="block text-xs font-semibold leading-tight">{t.label}</span>
                  <span className="block text-[10.5px] text-[#8391ae] mt-0.5 leading-snug">{t.subtitle}</span>
                </span>
              </button>
            );
          })}
        </aside>

        {/* Right Docs Content */}
        <div className="lg:col-span-9 space-y-5">
          {/* ==============================================================
              SECTION 1: OVERVIEW & 1-MODE LAUNCH ARCHITECTURE
             ============================================================== */}
          {section === 'overview' && (
            <div className="space-y-4">
              <div className="poodfun-card rounded-[20px] p-6 space-y-4">
                <h2 className="text-xl font-bold text-[#f7f9ff]">How Poodfun 1-Mode Instant Shielded Launch Works</h2>
                <p className="text-xs sm:text-[13px] text-[#bcc6dc] leading-relaxed">
                  Conventional launchpads force an ugly tradeoff: slow presales concentrate supply in 10–30 insider
                  wallets, while public bonding curves expose every early buyer to copy-trading bots, wallet
                  doxxing, and instant creator/whale dumps. Poodfun unifies instant V2 liquidity, Groth16
                  zero-knowledge shielded accumulation, and liquidity-guarded vesting into{' '}
                  <span className="text-[#f7f9ff] font-medium">one single atomic 1-click launch</span>:
                </p>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {[
                    {
                      step: '01',
                      title: 'Atomic 1-Click V2 Launch (instantLaunchCoin)',
                      desc: 'Mints exactly 1,000,000,000 tokens in one tx: 800M (80%) seeds a PancakeSwap-style V2 pool with LP tokens burned permanently, while 200M locks transparently inside Flap TokenDockRouter.',
                    },
                    {
                      step: '02',
                      title: 'Zero-Friction Groth16 ZK Buying',
                      desc: 'No commit-reveal delay or manual privacy enrollment. Traders simply keep ZK Private (Groth16) ON in the trade panel to lock quantized whole tokens + ERC-4626 quote fee shares inside the Depth-16 Poseidon Merkle Pool.',
                    },
                    {
                      step: '03',
                      title: 'Unlinkable Fresh-Wallet Withdrawal',
                      desc: 'When ready, your browser generates a Groth16 ZK-SNARK proof (~0.6s via snarkjs WASM) to withdraw clean round chunks to ANY brand-new Wallet B — emitting zero leafIndex, noteId, or Wallet A on-chain.',
                    },
                    {
                      step: '04',
                      title: 'Unbreakable <=2.00%/24h Chart Guard',
                      desc: 'ALL 200M non-pool tokens (150M Direct Trader Loyalty + 50M Creator Vesting) share a hard global daily release cap anchored to live synced V2 pool reserves with a symmetric ±25%/day anti-manipulation clamp.',
                    },
                  ].map((item) => (
                    <div key={item.step} className="rounded-2xl border border-[#27324a] bg-[#0b101b]/75 p-4 space-y-2">
                      <span className="font-mono-num text-[11px] font-bold text-[#52e3be]">STEP {item.step}</span>
                      <h3 className="text-sm font-semibold text-[#f7f9ff]">{item.title}</h3>
                      <p className="text-xs text-[#8391ae] leading-relaxed">{item.desc}</p>
                    </div>
                  ))}
                </div>
              </div>

              {/* Comparison Matrix */}
              <div className="poodfun-card rounded-[20px] p-6 space-y-4">
                <h3 className="text-base font-semibold text-[#f7f9ff]">Why Poodfun vs Standard Launchpads</h3>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs border-collapse">
                    <thead>
                      <tr className="border-b border-[#27324a] text-[#8391ae] text-[11px] uppercase tracking-wider">
                        <th className="py-2.5 pr-4 font-medium">Dimension</th>
                        <th className="py-2.5 px-3 font-medium">Standard Bonding Curve</th>
                        <th className="py-2.5 px-3 font-medium">Presale Launchpad</th>
                        <th className="py-2.5 pl-3 font-semibold text-[#52e3be]">Poodfun v3.1.0 (Flap + ZK)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#27324a]/60 text-[#bcc6dc]">
                      {[
                        [
                          'Immediate Public Float',
                          'Gradual curve until migration',
                          '0% until presale finishes',
                          '80% (800M) instant V2 pool · LP burned',
                        ],
                        [
                          'Buyer Wallet Privacy',
                          '100% public & copy-traded',
                          'Public contributor list',
                          'Groth16 ZK Depth-16 Poseidon Pool (Wallet A ≠ B)',
                        ],
                        [
                          'Amount Fingerprinting',
                          'Exact 18-decimal swap link',
                          'Exact allocation visible',
                          'Whole-token buckets + encrypted changeCommitment',
                        ],
                        [
                          'Insider / Vesting Dump Risk',
                          'Sniper wallets dump freely',
                          'Cliff unlocks crash price -90%',
                          'All 200M capped <=2.00%/24h (±25%/d clamp)',
                        ],
                        [
                          'Quote Asset Support',
                          'BNB only',
                          'BNB / USDT only',
                          'BNB, USDT, USD1 + Ondo RWA Stocks (TSLAon/NVDAon/AAPLon)',
                        ],
                      ].map(([dim, std, pre, pood]) => (
                        <tr key={dim}>
                          <td className="py-2.5 pr-4 font-medium text-[#f7f9ff] whitespace-nowrap">{dim}</td>
                          <td className="py-2.5 px-3 text-[#8391ae]">{std}</td>
                          <td className="py-2.5 px-3 text-[#8391ae]">{pre}</td>
                          <td className="py-2.5 pl-3 font-medium text-[#9af4d8]">{pood}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Supported Quote Pairs */}
              <div className="poodfun-card rounded-[20px] p-6 space-y-4">
                <div className="flex items-center gap-2">
                  <Sparkles className="h-4 w-4 text-[#5cc8f5]" />
                  <h3 className="text-base font-semibold text-[#f7f9ff]">Supported Liquidity Quote Pairs (Native + RWA Stocks)</h3>
                </div>
                <p className="text-xs text-[#bcc6dc] leading-relaxed">
                  Every Flap quote currency plus 18-decimal Ondo Tokenized Real-World Stocks are natively whitelisted
                  on-chain in <span className="font-mono-num text-[#f7f9ff]">PoodfunGhostVaultFactory</span> with
                  identical 18-decimal pricing, balance-delta fee accounting, and BSC Mainnet mirror references:
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                  {QUOTE_TOKENS.map((q) => (
                    <div
                      key={q.symbol}
                      className="rounded-xl border border-[#27324a] bg-[#0b101b]/80 p-3 flex items-center gap-2.5"
                    >
                      <QuoteLogo symbol={q.symbol} size={26} />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-1">
                          <p className="text-xs font-semibold text-[#f7f9ff] truncate">{q.symbol}</p>
                          <span className="text-[9.5px] font-mono-num uppercase text-[#5cc8f5]">
                            {q.category === 'STOCK_RWA' ? 'RWA Stock' : q.category}
                          </span>
                        </div>
                        <p className="text-[10.5px] text-[#8391ae] truncate">{q.name}</p>
                        <p className="text-[10px] font-mono-num text-[#64748b] truncate mt-0.5">
                          Mainnet: {q.mainnetMirror === '0x0000000000000000000000000000000000000000' ? 'Native BNB' : shortAddr(q.mainnetMirror, 6, 4)}
                        </p>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* ==============================================================
              SECTION 2: GROTH16 ZK PRIVACY SPECIFICATION
             ============================================================== */}
          {section === 'privacy' && (
            <div className="space-y-4">
              <div className="poodfun-card rounded-[20px] p-6 space-y-4">
                <h2 className="text-xl font-bold text-[#f7f9ff]">Dual-Layer Cryptographic Privacy Architecture</h2>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="rounded-2xl border border-[#52e3be]/30 bg-[#52e3be]/[0.05] p-4 space-y-2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#9af4d8]">
                      <Shield className="h-3.5 w-3.5" /> Layer 1 · Groth16 ZK-SNARK Shielded Pool
                    </span>
                    <p className="text-xs text-[#bcc6dc] leading-relaxed">
                      Buying with <strong className="text-[#f7f9ff]">ZK Private (Groth16)</strong> executes{' '}
                      <code className="font-mono-num text-[#9af4d8]">buyShieldedZk(quoteIn, minOut, tokenSecretHash, rewardSecretHash)</code>.
                      Whole-token deposits (&ge;1 token, wei-dust trimmed) and pure single-asset ERC-4626 Quote Fee shares
                      are hashed on-chain via <code className="font-mono-num text-[#9af4d8]">PoodfunPoseidonT3</code> into
                      a permissioned <strong className="text-[#f7f9ff]">Depth-16 Merkle Tree (65,536 leaves · 256 roots)</strong>.
                    </p>
                  </div>

                  <div className="rounded-2xl border border-[#5cc8f5]/30 bg-[#5cc8f5]/[0.05] p-4 space-y-2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#7dd3fc]">
                      <Lock className="h-3.5 w-3.5" /> Layer 2 · Creator EIP-712 Ghost Notes &amp; splitNote()
                    </span>
                    <p className="text-xs text-[#bcc6dc] leading-relaxed">
                      Creators burn 100% of initial LP and bind their 50% fee revenue + 50M Creator Vesting behind uniform
                      EIP-712 commitments:{' '}
                      <code className="font-mono-num text-[#7dd3fc]">keccak256(abi.encode(claimSigner, salt))</code>.
                      Claim privately to any fresh wallet via Gasless Relayers (&le;1% fee cap), privately divide notes with{' '}
                      <code className="font-mono-num text-[#7dd3fc]">splitNote()</code>, or recover expired launches via{' '}
                      <code className="font-mono-num text-[#7dd3fc]">refundExpired()</code>.
                    </p>
                  </div>
                </div>
              </div>

              {/* Circuit Spec & Exact Formulas */}
              <div className="poodfun-card rounded-[20px] p-6 space-y-4">
                <h3 className="text-base font-semibold text-[#f7f9ff]">
                  Groth16 Circuit Specification (<code className="font-mono-num text-[#9af4d8]">shielded_claim.circom</code> · 12,659 R1CS Constraints)
                </h3>
                <div className="rounded-2xl border border-[#27324a] bg-[#0b101b] p-4 font-mono-num text-[11.5px] text-[#9af4d8] space-y-1.5 overflow-x-auto leading-relaxed">
                  <div className="text-[#8391ae]">// 1. Domain Separation (prevents cross-chain, cross-token &amp; token-vs-reward replay)</div>
                  <div>domain = keccak256(abi.encode(chainId, zkPool, assetOrVault, kind)) % SNARK_FIELD</div>
                  <div className="text-[#8391ae] pt-1">// 2. Poseidon(2) Leaf &amp; Unlinkable Nullifier (zero leafIndex exposure)</div>
                  <div>secretHash    = Poseidon(secret, nullifier)          // secret != 0, nullifier != 0</div>
                  <div>leaf          = Poseidon(Poseidon(secretHash, noteAmount), domain)</div>
                  <div>nullifierHash = Poseidon(nullifier, domain)          // emitted publicly on claim</div>
                  <div className="text-[#8391ae] pt-1">// 3. Value Conservation + Encrypted Change Note (defeats AMM amount correlation)</div>
                  <div>noteAmount == withdrawAmount + changeAmount          // all &lt; 2^120, withdrawAmount &gt; 0</div>
                  <div>changeCommitment = (changeAmount == 0) ? 0 : Poseidon(Poseidon(Poseidon(cSec, cNul), changeAmount), domain)</div>
                  <div className="text-[#8391ae] pt-1">// 4. Quadratic Public Input Binding (prevents MEV/relayer front-running)</div>
                  <div>relayerAndFee = (uint256(relayer) &lt;&lt; 16) | relayerFeeBps   // &lt; 2^176, recipient &lt; 2^160</div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                  <div className="rounded-xl border border-[#27324a] bg-[#0b101b]/75 p-3.5 space-y-1.5">
                    <p className="font-semibold text-[#f7f9ff]">7 Public Inputs (Verified On-Chain)</p>
                    <p className="font-mono-num text-[11px] text-[#9af4d8] leading-relaxed">
                      [root, nullifierHash, domain, withdrawAmount, changeCommitment, recipient, relayerAndFee]
                    </p>
                    <p className="text-[11px] text-[#8391ae]">
                      Checked by <code className="font-mono-num">Groth16ShieldedClaimVerifier</code> with canonical
                      BN254 base-field check (<code className="font-mono-num">pAy &lt; q</code>).
                    </p>
                  </div>
                  <div className="rounded-xl border border-[#27324a] bg-[#0b101b]/75 p-3.5 space-y-1.5">
                    <p className="font-semibold text-[#f7f9ff]">Private Witnesses (Never Leave Browser)</p>
                    <p className="font-mono-num text-[11px] text-[#7dd3fc] leading-relaxed">
                      secret, nullifier, noteAmount, pathElements[16], pathIndices[16], changeSecret, changeNullifier
                    </p>
                    <p className="text-[11px] text-[#8391ae]">
                      Proved client-side in ~0.6s using <code className="font-mono-num">snarkjs</code> WASM
                      (<code className="font-mono-num">pot14</code>); neither server nor relayer ever sees any secret.
                    </p>
                  </div>
                </div>
              </div>

              {/* 4 Anti-Heuristics Defenses */}
              <div className="poodfun-card rounded-[20px] p-6 space-y-3">
                <h3 className="text-base font-semibold text-[#f7f9ff]">How Poodfun Defeats On-Chain Tracking Heuristics</h3>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                  {[
                    {
                      title: '1. Whole-Token Quantization (Zero Wei Fingerprint)',
                      body: 'AMM swaps produce unique 18-decimal token amounts (e.g. 412,918.384910284719283741). buyShieldedZk() quantizes shielded deposits to exact 1e18 whole-token units (refunding sub-1-token dust directly to pool liquidity), stripping exact-amount fingerprints at deposit time.',
                    },
                    {
                      title: '2. Round Partial Chunks + Encrypted Change',
                      body: 'Instead of withdrawing 100% of a unique balance in one shot, traders claim clean round chunks (25% / 50% / round integer) while the circuit proves and inserts an encrypted changeCommitment back into the shared Depth-16 Merkle pool.',
                    },
                    {
                      title: '3. Bound Relayer Proof JSON (Zero Secret)',
                      body: 'Exporting a Bound Relayer Proof JSON shares ONLY the Groth16 proof + public calldata bound to your exact Fresh Wallet B and relayer address (fee <=1%). Open relayers with non-zero fee revert on-chain (InvalidRelayerConfig) to stop mempool fee theft.',
                    },
                    {
                      title: '4. Zero Per-Note RPC Nullifier Leakage',
                      body: 'Instead of querying nullifierSpent(myNullifier) per note (which would reveal your notes to an RPC node), the frontend scans public ShieldedTokensClaimed / RewardProofConsumed logs and checks spent status 100% locally in browser memory.',
                    },
                  ].map((card) => (
                    <div key={card.title} className="rounded-xl border border-[#27324a] bg-[#0b101b]/75 p-3.5 space-y-1">
                      <p className="font-semibold text-[#f7f9ff]">{card.title}</p>
                      <p className="text-[11.5px] text-[#8391ae] leading-relaxed">{card.body}</p>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* ==============================================================
              SECTION 3: STEP-BY-STEP USER & RELAYER PLAYBOOK
             ============================================================== */}
          {section === 'howto' && (
            <div className="space-y-4">
              {/* Buyer ZK Playbook */}
              <div className="poodfun-card rounded-[20px] p-6 space-y-4">
                <div className="flex items-center gap-2">
                  <Shield className="h-4 w-4 text-[#52e3be]" />
                  <h2 className="text-lg font-bold text-[#f7f9ff]">Buyer Playbook: True Unlinkable ZK Acquisition</h2>
                </div>
                <ol className="space-y-2.5 text-xs text-[#bcc6dc]">
                  {[
                    [
                      '1. Shield with a Uniform Tier',
                      'Open any coin Terminal, keep ZK Private (Groth16) selected, and pick a Uniform Privacy Tier (e.g. 0.01 tBNB or 100 tUSDT). Before signing, Poodfun writes a local Write-Ahead Secret Journal so secrets survive browser crashes.',
                    ],
                    [
                      '2. Let the Anonymity Set Grow',
                      'Avoid claiming in the very next block. Check the live Token Set and Global Merkle Pool counters (256-root history gives ample time while new deposits mix into the Depth-16 tree).',
                    ],
                    [
                      '3. Withdraw Clean Round Chunks to a Fresh Wallet B',
                      'Go to Rewards → My Groth16 ZK Shielded Notes, click Claim Tokens, choose a clean round chunk (e.g. 50% or 25% — remaining balance auto-rolls into an encrypted change note), click Generate Fresh Wallet B, and download the mandatory Fresh Wallet JSON backup.',
                    ],
                    [
                      '4. Separate the Gas Payer (Critical OpSec!)',
                      'For true L1 unlinkability, do NOT submit Wallet B’s claim directly from buyer Wallet A (the UI flashes a red warning if you try). Either switch MetaMask to an independent wallet/relayer or click Export Relayer Proof JSON (0 secrets inside!) and broadcast from any unrelated wallet or relayer service.',
                    ],
                    [
                      '5. Claim Pure ERC-4626 Quote Fee Rewards Privately',
                      'Every ZK Private buy also mints a separate Shielded Quote Reward Note (domain kind = 2). Claim your share of the 40% Trader Quote Fee pool to any fresh wallet via a Groth16 proof — zero dilution, zero Wallet A link.',
                    ],
                  ].map(([title, desc]) => (
                    <li key={title} className="rounded-xl border border-[#27324a] bg-[#0b101b]/75 p-3.5 space-y-1">
                      <p className="font-semibold text-[#9af4d8]">{title}</p>
                      <p className="text-[#bcc6dc] leading-relaxed">{desc}</p>
                    </li>
                  ))}
                </ol>
              </div>

              {/* Creator & Direct Trader Playbooks */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="poodfun-card rounded-[20px] p-5 space-y-3">
                  <div className="flex items-center gap-2">
                    <KeyRound className="h-4 w-4 text-[#5cc8f5]" />
                    <h3 className="text-base font-semibold text-[#f7f9ff]">Creator Playbook (Revenue Tab)</h3>
                  </div>
                  <ul className="space-y-2 text-xs text-[#bcc6dc]">
                    {[
                      'Click + Create in the top navbar, upload an image (auto-compressed <= 4.5 KB so launch gas always succeeds), optionally add X / Telegram / Website links, pick any Flap or Ondo Stock pair, and click Instant V2 Launch.',
                      '800M (80%) goes live in the burned-LP V2 pool immediately; your 50% Vault fee revenue + 50M Creator Vesting are auto-sliced into uniform EIP-712 Creator Ghost Notes.',
                      'Open Revenue to claim quote fees + liquidity-guarded vesting tokens to any fresh wallet via EIP-712 Stealth Tickets, or click Split Note to privately divide notes with co-founders on-chain.',
                    ].map((pt) => (
                      <li key={pt} className="flex items-start gap-2">
                        <ArrowRight className="h-3.5 w-3.5 text-[#5cc8f5] shrink-0 mt-0.5" />
                        <span className="leading-relaxed">{pt}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                <div className="poodfun-card rounded-[20px] p-5 space-y-3">
                  <div className="flex items-center gap-2">
                    <Coins className="h-4 w-4 text-[#fbbf24]" />
                    <h3 className="text-base font-semibold text-[#f7f9ff]">Direct Trader Playbook (Standard Mode)</h3>
                  </div>
                  <ul className="space-y-2 text-xs text-[#bcc6dc]">
                    {[
                      'Prefer instant tokens directly in your connected wallet without managing ZK notes? Switch the trade panel toggle to Standard.',
                      'Every Standard buy/sell >= 10,000 wei automatically builds your MasterChef loyalty weight inside PoodfunGhostVault (precision 1e27).',
                      'Open Rewards → Direct Trader Loyalty Rewards and click Claim Direct Rewards to collect your share of both the 40% Trader Quote Fee pool AND the 150M TokenDock Loyalty pool (guarded <=2.00%/24h).',
                    ].map((pt) => (
                      <li key={pt} className="flex items-start gap-2">
                        <ArrowRight className="h-3.5 w-3.5 text-[#fbbf24] shrink-0 mt-0.5" />
                        <span className="leading-relaxed">{pt}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            </div>
          )}

          {/* ==============================================================
              SECTION 4: TOKENOMICS, 2.0% FEE & ANTI-DUMP MATH
             ============================================================== */}
          {section === 'tokenomics' && (
            <div className="space-y-4">
              {/* Supply 80/15/5 */}
              <div className="poodfun-card rounded-[20px] p-6 space-y-4">
                <h2 className="text-xl font-bold text-[#f7f9ff]">Fixed 1,000,000,000 Supply (80 / 15 / 5)</h2>
                <div className="h-3 rounded-full overflow-hidden flex border border-[#27324a]">
                  <div className="bg-[#48dfa8] w-[80%]" title="80% Burned-LP V2 Pool" />
                  <div className="bg-[#5cc8f5] w-[15%]" title="15% Direct Trader Loyalty" />
                  <div className="bg-[#fbbf24] w-[5%]" title="5% Creator Private Vesting" />
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                  {[
                    [
                      '800,000,000 (80%)',
                      'Instant Burned-LP V2 Pool',
                      'Immediately tradable from block 1 with LP tokens burned permanently. Prevents early supply monopolies.',
                      'text-[#48dfa8]',
                    ],
                    [
                      '150,000,000 (15%)',
                      'Direct Trader Loyalty (TokenDock)',
                      'Custodied in Flap TokenDockRouter and streamed losslessly to Direct Traders anchored on first qualifying buy, capped <=2%/24h.',
                      'text-[#5cc8f5]',
                    ],
                    [
                      '50,000,000 (5%)',
                      'Creator Private Vesting (TokenDock)',
                      'Linearly vested per-second via EIP-712 Creator Ghost Notes — strictly bounded by the same <=2%/24h anti-dump ceiling.',
                      'text-[#fbbf24]',
                    ],
                  ].map(([amt, title, desc, color]) => (
                    <div key={title} className="rounded-2xl border border-[#27324a] bg-[#0b101b]/80 p-4 space-y-1.5">
                      <p className={`font-mono-num text-sm font-bold ${color}`}>{amt}</p>
                      <p className="text-xs font-semibold text-[#f7f9ff]">{title}</p>
                      <p className="text-[11.5px] text-[#8391ae] leading-relaxed">{desc}</p>
                    </div>
                  ))}
                </div>
              </div>

              {/* Clean 2.0% Fee Breakdown */}
              <div className="poodfun-card rounded-[20px] p-6 space-y-4">
                <h3 className="text-base font-semibold text-[#f7f9ff]">Immutable 2.0% All-in-One Trading Fee Split</h3>
                <p className="text-xs text-[#bcc6dc] leading-relaxed">
                  Zero confusing tax sliders or admin rug switches. Every launch deploys with an immutable{' '}
                  <strong className="text-[#f7f9ff]">2.00% (200 bps)</strong> swap fee (rounded up via{' '}
                  <code className="font-mono-num text-[#9af4d8]">mulDivUp</code> to eliminate zero-tax dust splits):
                </p>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs border-collapse">
                    <thead>
                      <tr className="border-b border-[#27324a] text-[#8391ae] text-[11px] uppercase tracking-wider">
                        <th className="py-2 pr-4 font-medium">Destination</th>
                        <th className="py-2 px-3 font-medium">Share of Fee</th>
                        <th className="py-2 px-3 font-medium">% of Trade Volume</th>
                        <th className="py-2 pl-3 font-medium">Mechanism</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#27324a]/60 text-[#bcc6dc]">
                      {[
                        ['Creator Private Revenue', '42.5% (50% of Vault)', '0.85%', 'EIP-712 Creator Ghost Notes + splitNote()'],
                        ['Trader Quote Fee Rewards', '34.0% (40% of Vault)', '0.68%', 'Direct MasterChef + Pure Single-Asset ERC-4626 ZK'],
                        ['Platform Treasury', '8.5% (10% of Vault)', '0.17%', 'Pull claim + Guardian push fallback'],
                        ['Permanent Auto-Burn', '10.0% (Direct)', '0.20%', 'Deflationary buy-and-burn on every swap'],
                        ['Flap Commission', '5.0% (Direct)', '0.10%', 'Native Flap Pool Launch infrastructure fee'],
                      ].map(([dest, share, vol, mech]) => (
                        <tr key={dest}>
                          <td className="py-2.5 pr-4 font-medium text-[#f7f9ff] whitespace-nowrap">{dest}</td>
                          <td className="py-2.5 px-3 font-mono-num text-[#9af4d8] whitespace-nowrap">{share}</td>
                          <td className="py-2.5 px-3 font-mono-num text-[#f7f9ff] whitespace-nowrap">{vol}</td>
                          <td className="py-2.5 pl-3 text-[#8391ae]">{mech}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Pure ERC-4626 ZK Reward Math */}
              <div className="poodfun-card rounded-[20px] p-6 space-y-3">
                <h3 className="text-base font-semibold text-[#f7f9ff]">Pure Single-Asset ERC-4626 Anti-Snipe ZK Reward Pool</h3>
                <p className="text-xs text-[#bcc6dc] leading-relaxed">
                  In naive reward vaults, a late whale buys right after fees accumulate and steals half the pool from
                  earlier buyers. Poodfun v3.1.0 isolates ZK Trader Rewards into a{' '}
                  <strong className="text-[#f7f9ff]">pure single-asset quote-token ERC-4626 share pool</strong> with
                  virtual inflation protection (<code className="font-mono-num text-[#9af4d8]">1e6</code> offset) and
                  proportional <code className="font-mono-num text-[#9af4d8]">totalZkVolume</code> retirement on claim:
                </p>
                <div className="rounded-2xl border border-[#27324a] bg-[#0b101b] p-4 font-mono-num text-[11.5px] text-[#9af4d8] space-y-1.5 overflow-x-auto">
                  <div>sharesMinted = floor(zkVolume * (totalZkRewardShares + 1e6) / (zkQuotePool + 1e6))</div>
                  <div>quoteOut     = floor(burnShares * (zkQuotePool + 1e6) / (totalZkRewardShares + 1e6))</div>
                  <div>volumeBurned = (burnShares == totalZkRewardShares) ? totalZkVolume : (totalZkVolume * burnShares) / totalZkRewardShares</div>
                </div>
                <p className="text-[11.5px] text-[#8391ae] leading-relaxed">
                  Because share price increases as <code className="font-mono-num">zkQuotePool</code> grows, a late
                  whale receives fewer shares per dollar and <strong className="text-[#f7f9ff]">cannot dilute earlier ZK buyers</strong>.
                  Burning proportional <code className="font-mono-num">totalZkVolume</code> ensures exited ZK traders
                  stop routing future fees into an empty pool.
                </p>
              </div>

              {/* Liquidity-Guarded Vesting Formula & $10M Worked Example */}
              <div className="poodfun-card rounded-[20px] p-6 space-y-4">
                <h3 className="text-base font-semibold text-[#f7f9ff]">
                  Liquidity-Guarded Vesting (&le;2.00% / 24h) + Symmetric &plusmn;25%/day Reserve Clamp
                </h3>
                <p className="text-xs text-[#bcc6dc] leading-relaxed">
                  Instead of naïve calendar cliffs that let insiders dump 10% of supply in one block and crash a token
                  toward $0, <span className="font-mono-num text-[#f7f9ff]">PoodfunGhostVault</span> throttles ALL
                  200M TokenDock tokens using a live synced V2 pool reserve ceiling:
                </p>
                <div className="rounded-2xl border border-[#27324a] bg-[#0b101b] p-4 font-mono-num text-[11.5px] text-[#9af4d8] space-y-1.5 overflow-x-auto">
                  <div>deltaBound           = (prevSyncedReserve * 2500 * epochDuration) / (10_000 * 1 days)</div>
                  <div>effectivePoolReserve = clamp(liveV2TokenReserve, prev - deltaBound, prev + deltaBound)</div>
                  <div>epochGlobalCap       = (effectivePoolReserve * 200) / 10_000   // &lt;= 2.00% per 24h</div>
                  <div>maxSingleEpochImpact ≈ 1 - (1 / 1.02)^2 = 3.88% max theoretical sell dip</div>
                </div>
                <div className="rounded-2xl border border-[#52e3be]/25 bg-[#52e3be]/[0.05] p-4 space-y-1.5 text-xs">
                  <p className="font-semibold text-[#9af4d8]">Worked Example: $10M Market Cap Stress Test</p>
                  <p className="text-[#bcc6dc] leading-relaxed">
                    Suppose a token pumps to <strong className="text-[#f7f9ff]">$10,000,000 MCAP</strong> and public
                    buying drains the V2 pool reserve from 800M down to <strong className="text-[#f7f9ff]">12,000,000 tokens</strong>.
                    Even if 100% of Creator + Trader vesting is unlocked on the calendar, the entire vault across ALL
                    claimers combined can release at most{' '}
                    <strong className="text-[#9af4d8]">240,000 tokens per 24h (2.00% of 12M)</strong> — keeping the
                    worst-case simultaneous sell impact strictly under <strong className="text-[#f7f9ff]">3.88%</strong>{' '}
                    with zero unvested tokens lost (lossless carry-over into future epochs).
                  </p>
                </div>
              </div>
            </div>
          )}

          {/* ==============================================================
              SECTION 5: AUDIT HARDENING & HONEST THREAT MODEL
             ============================================================== */}
          {section === 'security' && (
            <div className="space-y-4">
              <div className="poodfun-card rounded-[20px] p-6 space-y-4">
                <h2 className="text-xl font-bold text-[#f7f9ff]">3-Track Deep Adversarial Audit Hardening (v3.1.0)</h2>
                <p className="text-xs sm:text-[13px] text-[#bcc6dc] leading-relaxed">
                  Prior to BSC Testnet v3.1.0 deployment and 30/30 Sourcify verification, Poodfun underwent a full
                  3-track adversarial review across (1) Circom &amp; Poseidon Cryptography, (2) Solidity DeFi /
                  ERC-4626 / Flap Spec, and (3) Frontend Key Custody &amp; RPC Privacy. Every finding was remediated
                  and covered by our 7 adversarial Hardhat test suites:
                </p>

                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs border-collapse">
                    <thead>
                      <tr className="border-b border-[#27324a] text-[#8391ae] text-[11px] uppercase tracking-wider">
                        <th className="py-2 pr-3 font-medium">Attack Vector Caught</th>
                        <th className="py-2 px-3 font-medium">Layer</th>
                        <th className="py-2 pl-3 font-medium">v3.1.0 On-Chain / Client Fix</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#27324a]/60 text-[#bcc6dc]">
                      {[
                        [
                          'Permissionless Merkle tree spam DoS',
                          'ZK Pool',
                          'Factory/Vault/Token allowlist (registerLaunch) + >= 1 ether whole-token floor + Depth-16 (65,536 leaves).',
                        ],
                        [
                          'Open-relayer MEV fee theft in mempool',
                          'ZK Pool & UI',
                          'Reverts InvalidRelayerConfig if relayer == address(0) && feeBps != 0; Bound Relayer Proof JSON export added.',
                        ],
                        [
                          '18-decimal AMM wei-dust fingerprinting',
                          'AMM Pool',
                          'buyShieldedZk() quantizes deposits to exact 1e18 whole-token units + encrypted changeCommitment on partial claims.',
                        ],
                        [
                          'BN254 proof malleability & field overflow',
                          'Verifier / Poseidon',
                          'Canonical pAy < q check in Groth16Verifier, strict < F check in PoseidonT3, non-zero & distinct nullifier guards.',
                        ],
                        [
                          'Dual-asset ERC-4626 vesting snipe & dust drain',
                          'GhostVault',
                          'Isolated pure single-asset quote-fee ERC-4626 (1e6 offset, no 1-share dust floor, proportional totalZkVolume burn).',
                        ],
                        [
                          'Flash-loan inflate / flash-buy starve vesting',
                          'GhostVault',
                          'Symmetric ±25%/day reserve clamp scaled by epochDuration / 1 days + anchored traderVestingStartedAt.',
                        ],
                        [
                          'Per-note RPC nullifier correlation & secret loss',
                          'Frontend',
                          'Local log-based spent-nullifier sync (zero per-note RPC queries), write-ahead secret journal, mandatory Fresh Wallet B backup.',
                        ],
                      ].map(([vec, layer, fix]) => (
                        <tr key={vec}>
                          <td className="py-2.5 pr-3 font-medium text-[#f7f9ff]">{vec}</td>
                          <td className="py-2.5 px-3 font-mono-num text-[11px] text-[#5cc8f5] whitespace-nowrap">{layer}</td>
                          <td className="py-2.5 pl-3 text-[#bcc6dc] leading-relaxed">{fix}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Honest Threat Model & Testnet Ceremony Disclosure */}
              <div className="poodfun-card rounded-[20px] p-6 space-y-3">
                <h3 className="text-base font-semibold text-[#f7f9ff]">Honest L1 Boundary &amp; Trusted Setup Disclosure</h3>
                <ul className="space-y-2.5 text-xs text-[#bcc6dc]">
                  {[
                    'What is mathematically proven hidden: The graph link between buyer Wallet A and holder/claimer Wallet B. Groth16 claims emit ONLY a random Poseidon nullifierHash, recipient Wallet B, round withdrawAmount, and encrypted changeCommitment — never emitting leafIndex, buyNoteId, or Wallet A.',
                    'Honest public L1 boundary: On a transparent L1 like BNB Smart Chain, Wallet A’s deposit transaction into PoodfunZkShieldedPool is visible. Strong practical unlinkability requires (a) choosing uniform buy tiers, (b) waiting for other deposits in the Merkle pool, and (c) claiming round chunks to a Fresh Wallet B via an independent relayer rather than self-relaying from Wallet A.',
                    'Zero Server Key Custody: All note secrets, nullifiers, and EIP-712 Creator Ghost Note keys are generated locally via crypto.getRandomValues() and never transmitted to any server. Users must back up exported JSON receipts because clearing browser storage without a backup permanently forfeits unspent notes.',
                  ].map((pt) => (
                    <li key={pt} className="flex items-start gap-2">
                      <CheckCircle2 className="h-3.5 w-3.5 text-[#48dfa8] shrink-0 mt-0.5" />
                      <span className="leading-relaxed">{pt}</span>
                    </li>
                  ))}
                </ul>

                <div className="rounded-2xl border border-[#fbbf24]/30 bg-[#fbbf24]/[0.06] p-4 flex items-start gap-3 text-xs">
                  <AlertTriangle className="h-4 w-4 text-[#fbbf24] shrink-0 mt-0.5" />
                  <div className="space-y-1">
                    <p className="font-semibold text-[#fde68a]">Testnet Groth16 Ceremony Transparency Notice</p>
                    <p className="text-[#e2e8f0] leading-relaxed">
                      For this BSC Testnet hackathon prototype, the Phase 2 circuit proving key (
                      <code className="font-mono-num text-[#fde68a]">shielded_claim_final.zkey</code>) was compiled
                      with multi-round local contributions finalized via a random beacon (
                      <code className="font-mono-num text-[#fde68a]">snarkjs zkey beacon</code>), with intermediate
                      artifacts wiped. Before any BNB Mainnet launch, Poodfun requires a public{' '}
                      <strong className="text-white">Hermez Perpetual Powers of Tau + Multi-Party Phase 2 MPC ceremony</strong>.
                    </p>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* ==============================================================
              SECTION 6: FLAP SPEC & VERIFIED CONTRACTS
             ============================================================== */}
          {section === 'contracts' && <FlapSpecView />}
        </div>
      </div>
    </div>
  );
}
