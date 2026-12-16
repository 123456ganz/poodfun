'use client';

import { useRef, useState } from 'react';
import {
  CheckCircle2,
  Globe,
  ImagePlus,
  Loader2,
  Lock,
  Rocket,
  Send,
  Shield,
  Sparkles,
  Twitter,
  X,
  Zap,
} from 'lucide-react';
import { decodeEventLog, parseEther, zeroAddress, type Address } from 'viem';
import {
  DEPLOYED,
  QUOTE_TOKENS,
  fmtCompact,
  getConnectedWalletClient,
  isDeployedAddress,
  publicClient,
  safeWriteContract,
  waitForConfirmedReceipt,
  type QuoteTokenInfo,
} from '@/lib/chain';
import { ERC20_FAUCET_ABI, LAUNCHER_ABI, TESTNET_PORTAL_ABI } from '@/lib/abis';
import {
  addStoredNotes,
  autoSliceDeposit,
  createGhostNoteKeypair,
  encodeLaunchConfigPayload,
  randomBytes32,
  type StoredGhostNote,
} from '@/lib/poodfunCrypto';
import { toUserNotice, type UserNotice } from '@/lib/friendlyErrors';
import { TokenAvatar } from './TokenAvatar';
import { QuoteLogo } from './QuoteLogo';

const PAIR_PRESETS: Record<string, string[]> = {
  tBNB: ['0.002', '0.005', '0.01'],
  tUSDT: ['2000', '5000', '10000'],
  tUSD1: ['2000', '5000', '10000'],
  tTSLAon: ['50', '100', '200'],
  tNVDAon: ['100', '200', '400'],
  tAAPLon: ['50', '100', '200'],
};

const ARTWORK_PRESETS = [
  { label: 'Puffer', url: '/tokens/poodg.png' },
  { label: 'Cyber Bot', url: '/tokens/aethr.png' },
  { label: 'Quantum Core', url: '/tokens/hlc.png' },
  { label: 'Mecha Falcon', url: '/tokens/kstl.png' },
];

const DEFAULT_QUOTE: QuoteTokenInfo = QUOTE_TOKENS[0] || {
  address: '0x0000000000000000000000000000000000000000',
  name: 'Testnet BNB',
  symbol: 'tBNB',
  decimals: 18,
  priceUsd: 600,
  category: 'NATIVE',
  mainnetMirror: '0x0000000000000000000000000000000000000000',
};

/**
 * Center-crops and compresses any uploaded image into a crisp 96x96 WebP/JPEG data URI (<= 10KB)
 * so custom token logos live 100% on-chain inside Flap launcher metadata without centralized hosting.
 */
async function compressImageToDataUri(file: File): Promise<string> {
  const bitmapUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not decode selected image file.'));
      el.src = bitmapUrl;
    });

    const size = 96;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas unavailable in this browser.');

    const side = Math.min(img.width, img.height);
    const sx = (img.width - side) / 2;
    const sy = (img.height - side) / 2;
    ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);

    for (const q of [0.72, 0.56, 0.42]) {
      const webp = canvas.toDataURL('image/webp', q);
      if (webp.startsWith('data:image/webp') && webp.length <= 10_000) return webp;
    }
    const jpeg = canvas.toDataURL('image/jpeg', 0.65);
    if (jpeg.length <= 12_000) return jpeg;
    throw new Error('Image is too complex after compression. Try a simpler logo or paste an HTTPS URL.');
  } finally {
    URL.revokeObjectURL(bitmapUrl);
  }
}

export function CreateLaunchView({
  onCreated,
  onAccountSynced,
  onNotesUpdated,
  onNotify,
}: {
  onCreated: (newLauncher?: Address) => Promise<void>;
  onAccountSynced: (acc: Address) => void;
  onNotesUpdated?: (next: StoredGhostNote[]) => void;
  onNotify: (n: UserNotice) => void;
}) {
  const [launchMode, setLaunchMode] = useState<'instant' | 'seed'>('instant');
  const [name, setName] = useState('');
  const [symbol, setSymbol] = useState('');
  const [tagline, setTagline] = useState('');
  const [image, setImage] = useState<string>('/tokens/poodg.png');
  const [imageUrlInput, setImageUrlInput] = useState('');
  const [twitter, setTwitter] = useState('');
  const [telegram, setTelegram] = useState('');
  const [website, setWebsite] = useState('');
  const [showSocials, setShowSocials] = useState(false);
  const [selectedQuote, setSelectedQuote] = useState<QuoteTokenInfo>(DEFAULT_QUOTE);
  const [targetRaiseInput, setTargetRaiseInput] = useState('0.005');
  const [saleDays, setSaleDays] = useState(7);
  const [vestingMode, setVestingMode] = useState<'30d' | '1h'>('30d');
  const [submitting, setSubmitting] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);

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

  async function handleFileSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      onNotify({
        tone: 'warning',
        title: 'Invalid image file',
        message: 'Please select a PNG, JPG, or WebP token logo.',
      });
      return;
    }
    try {
      const dataUri = await compressImageToDataUri(file);
      setImage(dataUri);
      setImageUrlInput('');
    } catch (err) {
      onNotify(toUserNotice(err, 'Could not process token logo'));
    }
  }

  function applyImageUrl() {
    const trimmed = imageUrlInput.trim();
    if (!trimmed) return;
    if (!/^https:\/\/[^\s"'<>]+$/i.test(trimmed)) {
      onNotify({
        tone: 'warning',
        title: 'HTTPS URL required',
        message: 'Paste a direct https:// image link (PNG, JPG, or WebP).',
      });
      return;
    }
    setImage(trimmed);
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
      const metaObj: Record<string, string> = {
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
      };
      if (image) metaObj.image = image;
      if (twitter.trim()) metaObj.twitter = twitter.trim().startsWith('http') ? twitter.trim() : `https://x.com/${twitter.trim().replace(/^@/, '')}`;
      if (telegram.trim()) metaObj.telegram = telegram.trim().startsWith('http') ? telegram.trim() : `https://t.me/${telegram.trim().replace(/^@/, '')}`;
      if (website.trim()) metaObj.website = website.trim().startsWith('http') ? website.trim() : `https://${website.trim()}`;

      const meta = JSON.stringify(metaObj);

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

      let newLauncher: Address | undefined;
      let launchedVault: Address | undefined;

      if (launchMode === 'instant') {
        // 1-Click Instant V2 Launch: auto-generates uniform EIP-712 Stealth Ghost Notes in background!
        const slices = autoSliceDeposit(targetWei, targetWei);
        const generated = slices.map((amt) => ({ amt, kp: createGhostNoteKeypair() }));
        const isNative = selectedQuote.address.toLowerCase() === zeroAddress;

        if (!isNative) {
          const allowance = (await publicClient.readContract({
            address: selectedQuote.address,
            abi: ERC20_FAUCET_ABI,
            functionName: 'allowance',
            args: [account, portalAddr],
          })) as bigint;
          if (allowance < targetWei) {
            onNotify({
              tone: 'info',
              title: `Approve ${selectedQuote.symbol}`,
              message: `Approve ${targetRaiseInput} ${selectedQuote.symbol} once to launch straight into Live V2 Pool.`,
            });
            const appHash = await safeWriteContract({
              walletClient,
              account,
              address: selectedQuote.address,
              abi: ERC20_FAUCET_ABI,
              functionName: 'approve',
              args: [portalAddr, targetWei],
            });
            await waitForConfirmedReceipt(appHash);
          }
        }

        const hash = await safeWriteContract({
          walletClient,
          account,
          address: portalAddr,
          abi: TESTNET_PORTAL_ABI,
          functionName: 'instantLaunchCoin',
          args: [
            launcherFactoryAddr,
            payload,
            generated.map((g) => g.kp.commitment),
            generated.map((g) => g.amt),
          ],
          value: isNative ? saltFee + targetWei : saltFee,
        });

        const rcpt = await waitForConfirmedReceipt(hash);
        for (const log of rcpt.logs) {
          if (log.address.toLowerCase() !== portalAddr.toLowerCase()) continue;
          try {
            const dec = decodeEventLog({ abi: TESTNET_PORTAL_ABI, data: log.data, topics: log.topics });
            if (dec.eventName === 'FlapNewLauncherCreated') newLauncher = dec.args.launcher;
            if (dec.eventName === 'FlapDirectLaunched') launchedVault = dec.args.vault;
          } catch {
            // ignore
          }
        }

        // Automatically persist stealth LP Ghost Notes in Ghost Vault (zero manual setup!)
        if (newLauncher) {
          const exactOnChain = await Promise.all(
            generated.map(async (g, idx) => {
              try {
                const [, qAmt, tAlloc] = await publicClient.readContract({
                  address: newLauncher!,
                  abi: LAUNCHER_ABI,
                  functionName: 'getNote',
                  args: [BigInt(idx)],
                });
                return { idx, qAmt, tAlloc };
              } catch {
                return { idx, qAmt: g.amt, tAlloc: 0n };
              }
            })
          );
          const newStored: StoredGhostNote[] = generated.map((g, idx) => ({
            id: `${newLauncher!.toLowerCase()}:${idx}`,
            noteId: idx,
            launcher: newLauncher!,
            vault: launchedVault,
            tokenName: name.trim(),
            tokenSymbol: symbol.trim().toUpperCase(),
            quoteSymbol: selectedQuote.symbol,
            quoteAmountWei: exactOnChain[idx].qAmt.toString(),
            tokenAllocationWei: exactOnChain[idx].tAlloc.toString(),
            commitment: g.kp.commitment,
            salt: g.kp.salt,
            signerPrivateKey: g.kp.signerPrivateKey,
            signerAddress: g.kp.signerAddress,
            createdAt: Date.now(),
          }));
          const { merged } = addStoredNotes(newStored);
          onNotesUpdated?.(merged);
        }

        onNotify({
          tone: 'success',
          title: `${name.trim()} ($${symbol.trim().toUpperCase()}) is LIVE on V2!`,
          message: `800M (80%) public V2 pool live with LP burned + ${generated.length} stealth LP Ghost Notes saved automatically in Ghost Vault.`,
        });
      } else {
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
          title: `${name.trim()} ($${symbol.trim().toUpperCase()}) Ghost Seed Opened!`,
          message: 'Fast Ghost Seed LP pool is open on BSC Testnet. Graduates automatically to 80% V2 Pool at 100%.',
        });
      }
      setName('');
      setSymbol('');
      setTagline('');
      setTwitter('');
      setTelegram('');
      setWebsite('');
      await onCreated(newLauncher);
    } catch (err) {
      onNotify(toUserNotice(err, 'Launch deployment failed'));
    } finally {
      setSubmitting(false);
    }
  }

  const targetFloat = Math.max(Number(targetRaiseInput) || 0, 0);
  const targetUsd = targetFloat * selectedQuote.priceUsd;
  const v2OpenMcapUsd = targetUsd * 1.25; // 800M (80%) goes directly into V2 Pool!
  const previewName = name.trim() || 'Quantum Mesh';
  const previewSymbol = (symbol.trim() || 'QMESH').toUpperCase();
  const previewTagline =
    tagline.trim() || `Shielded ${selectedQuote.symbol} liquidity pool with <=2% V2 anti-dump vesting.`;

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      <form onSubmit={handleDeploy} className="lg:col-span-7 poodfun-card rounded-3xl p-6 space-y-5">
        <div className="flex items-start justify-between gap-4 pb-4 border-b border-slate-800/80">
          <div>
            <div className="inline-flex items-center gap-1.5 rounded-full bg-emerald-400/10 border border-emerald-400/25 px-2.5 py-0.5 text-[11px] font-medium text-emerald-300 mb-2">
              <Sparkles className="h-3 w-3" />
              All-in-One Flap Pool Launch · Zero Fee Sliders
            </div>
            <h2 className="text-xl font-bold text-white">Launch a New Coin on Poodfun</h2>
            <p className="text-xs text-[#8391ae] mt-1">
              80% instant public V2 float (LP burned), automatic background Stealth Privacy, 4% auto-sunset tax &amp;
              &le;2%/24h anti-dump guard.
            </p>
          </div>
        </div>

        {/* Launch Mode Switch: Default 1-Click Instant V2 Launch vs Optional Ghost Seed */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <button
            type="button"
            onClick={() => setLaunchMode('instant')}
            className={`rounded-2xl border p-3.5 text-left transition-colors ${
              launchMode === 'instant'
                ? 'border-[#52e3be]/60 bg-[#52e3be]/12'
                : 'border-[#27324a] bg-[#0b101b] hover:border-[#3d4e70]'
            }`}
          >
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#f7f9ff]">
                <Zap className="h-3.5 w-3.5 text-[#52e3be]" /> Instant V2 Launch
              </span>
              <span className="rounded-full bg-[#48dfa8]/20 px-2 py-0.5 text-[9.5px] font-semibold text-[#9af4d8]">
                1-Click · Live Now
              </span>
            </div>
            <p className="text-[11px] text-[#8391ae] mt-1">
              Seed LP &amp; open 80% public V2 trading immediately in 1 tx — stealth LP notes auto-saved.
            </p>
          </button>

          <button
            type="button"
            onClick={() => setLaunchMode('seed')}
            className={`rounded-2xl border p-3.5 text-left transition-colors ${
              launchMode === 'seed'
                ? 'border-[#5cc8f5]/60 bg-[#5cc8f5]/12'
                : 'border-[#27324a] bg-[#0b101b] hover:border-[#3d4e70]'
            }`}
          >
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#f7f9ff]">
                <Shield className="h-3.5 w-3.5 text-[#5cc8f5]" /> Fast Ghost Seed
              </span>
              <span className="rounded-full bg-[#5cc8f5]/15 px-2 py-0.5 text-[9.5px] font-semibold text-[#5cc8f5]">
                Optional Co-LP
              </span>
            </div>
            <p className="text-[11px] text-[#8391ae] mt-1">
              Split initial LP with 2–10 private Ghost Angels; auto-graduates to 80% V2 Pool at 100%.
            </p>
          </button>
        </div>

        {/* Token Artwork Uploader + Presets (Pump.fun / Flap style) */}
        <div className="space-y-2.5">
          <span className="text-xs font-medium text-slate-300 block">Token Image / Artwork</span>
          <div className="flex flex-col sm:flex-row items-start gap-4 rounded-2xl border border-slate-800 bg-slate-950/60 p-4">
            <div className="relative group shrink-0">
              <TokenAvatar
                src={image}
                symbol={previewSymbol}
                accent={selectedQuote.category === 'STOCK_RWA' ? '#38BDF8' : '#10F5A0'}
                sizeClass="h-20 w-20"
                roundedClass="rounded-2xl"
              />
              {image && (
                <button
                  type="button"
                  onClick={() => setImage('')}
                  aria-label="Clear image"
                  className="absolute -top-1.5 -right-1.5 h-5 w-5 rounded-full bg-slate-900 border border-slate-700 text-slate-300 hover:text-white flex items-center justify-center"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>

            <div className="flex-1 w-full space-y-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <input
                  ref={fileRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  onChange={handleFileSelect}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => fileRef.current?.click()}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-400/35 bg-emerald-400/12 px-3 py-1.5 text-xs font-medium text-emerald-200 hover:bg-emerald-400/20 transition"
                >
                  <ImagePlus className="h-3.5 w-3.5" />
                  Upload PNG / JPG
                </button>
                <div className="flex items-center gap-1.5">
                  {ARTWORK_PRESETS.map((p) => (
                    <button
                      key={p.url}
                      type="button"
                      onClick={() => {
                        setImage(p.url);
                        setImageUrlInput('');
                      }}
                      title={p.label}
                      className={`h-8 w-8 rounded-lg overflow-hidden border transition ${
                        image === p.url
                          ? 'border-emerald-400 ring-2 ring-emerald-400/30'
                          : 'border-slate-700 opacity-70 hover:opacity-100'
                      }`}
                    >
                      <img src={p.url} alt={p.label} className="h-full w-full object-cover" />
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center gap-1.5">
                <input
                  type="url"
                  placeholder="Or paste https:// image URL..."
                  value={imageUrlInput}
                  onChange={(e) => setImageUrlInput(e.target.value)}
                  className="poodfun-input flex-1 rounded-xl px-3 py-1.5 text-xs"
                />
                <button
                  type="button"
                  onClick={applyImageUrl}
                  className="rounded-xl border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-300 hover:text-white transition"
                >
                  Apply
                </button>
              </div>
              <p className="text-[10px] text-slate-500">
                Uploaded logos are auto-compressed to 96×96 WebP and stored directly on-chain in launcher metadata.
              </p>
            </div>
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
            Description / Meme Pitch
          </label>
          <input
            id="poodfun-tagline"
            type="text"
            maxLength={140}
            placeholder="Describe your coin, community meme, or protocol thesis..."
            value={tagline}
            onChange={(e) => setTagline(e.target.value)}
            className="poodfun-input w-full rounded-xl px-3.5 py-2.5 text-sm"
          />
        </div>

        {/* Optional Social Links toggle */}
        <div className="space-y-2.5">
          <button
            type="button"
            onClick={() => setShowSocials((v) => !v)}
            className="text-xs font-medium text-emerald-300 hover:text-emerald-200 transition inline-flex items-center gap-1.5"
          >
            {showSocials ? '− Hide social links (optional)' : '+ Add X / Telegram / Website links (optional)'}
          </button>
          {showSocials && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <div className="relative">
                <Twitter className="h-3.5 w-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  placeholder="https://x.com/..."
                  value={twitter}
                  onChange={(e) => setTwitter(e.target.value)}
                  className="poodfun-input w-full rounded-xl pl-8 pr-3 py-2 text-xs"
                />
              </div>
              <div className="relative">
                <Send className="h-3.5 w-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  placeholder="https://t.me/..."
                  value={telegram}
                  onChange={(e) => setTelegram(e.target.value)}
                  className="poodfun-input w-full rounded-xl pl-8 pr-3 py-2 text-xs"
                />
              </div>
              <div className="relative">
                <Globe className="h-3.5 w-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  placeholder="https://..."
                  value={website}
                  onChange={(e) => setWebsite(e.target.value)}
                  className="poodfun-input w-full rounded-xl pl-8 pr-3 py-2 text-xs"
                />
              </div>
            </div>
          )}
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
                      ? 'border-[#52e3be]/60 bg-[#52e3be]/12'
                      : 'border-[#27324a] bg-[#0b101b] hover:border-[#3d4e70]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="inline-flex items-center gap-2 text-sm font-semibold text-[#f7f9ff]">
                      <QuoteLogo symbol={q.symbol} size={22} />
                      {q.symbol}
                    </span>
                    <span
                      className={`text-[9px] font-semibold px-1.5 py-0.5 rounded-full ${
                        isStock
                          ? 'bg-[#5cc8f5]/15 text-[#5cc8f5]'
                          : q.category === 'NATIVE'
                            ? 'bg-[#fbbf24]/15 text-[#fbbf24]'
                            : 'bg-[#48dfa8]/15 text-[#48dfa8]'
                      }`}
                    >
                      {isStock ? 'STOCK' : q.category === 'NATIVE' ? 'NATIVE' : 'USD'}
                    </span>
                  </div>
                  <p className="text-[11px] text-[#8391ae] truncate mt-1.5">
                    {q.name} · ~${q.priceUsd}
                  </p>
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
              {v2OpenMcapUsd.toLocaleString('en-US', { maximumFractionDigits: 2 })} V2 Open MC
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
          {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : launchMode === 'instant' ? <Zap className="h-4 w-4" /> : <Rocket className="h-4 w-4" />}
          {!isReady
            ? 'Awaiting BSC Testnet Deployment'
            : submitting
              ? launchMode === 'instant'
                ? 'Launching Live V2 Pool…'
                : 'Deploying Ghost Seed…'
              : launchMode === 'instant'
                ? `Instant Launch Live V2 (${targetRaiseInput || '0'} ${selectedQuote.symbol} LP + 0.0001 tBNB)`
                : 'Open Fast Ghost Seed (0.0001 tBNB Salt Lock)'}
        </button>
      </form>

      <aside className="lg:col-span-5 space-y-4">
        {/* Live Pump.fun Token Card Preview */}
        <div className="poodfun-card rounded-3xl p-5 space-y-3">
          <div className="flex items-center justify-between text-[11px] uppercase tracking-wider text-slate-400">
            <span>Live Board Card Preview</span>
            <span className="text-emerald-300 font-mono-num">1B Supply</span>
          </div>
          <div className="rounded-2xl border border-slate-800/90 bg-slate-950/85 p-4 space-y-3">
            <div className="flex items-start gap-3.5">
              <div className="relative shrink-0">
                <TokenAvatar
                  src={image}
                  symbol={previewSymbol}
                  accent={selectedQuote.category === 'STOCK_RWA' ? '#5cc8f5' : '#52e3be'}
                  sizeClass="h-16 w-16"
                  roundedClass="rounded-2xl"
                />
                <span className="absolute -bottom-1 -right-1 rounded-full ring-2 ring-[#0b101b] bg-[#0b101b]">
                  <QuoteLogo symbol={selectedQuote.symbol} size={22} />
                </span>
              </div>
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="text-sm font-bold text-[#f7f9ff] truncate">{previewName}</span>
                    <span className="font-mono-num text-xs text-[#8391ae] shrink-0">${previewSymbol}</span>
                  </div>
                  <span className="inline-flex items-center gap-1 rounded-full bg-[#5cc8f5]/15 border border-[#5cc8f5]/30 px-2 py-0.5 text-[10px] font-medium text-[#5cc8f5] shrink-0">
                    <Lock className="h-2.5 w-2.5" /> Curve
                  </span>
                </div>
                <p className="font-mono-num text-xs font-semibold text-[#48dfa8] inline-flex items-center gap-1.5">
                  <span>V2 Open MC: ${fmtCompact(v2OpenMcapUsd, 1)}</span>
                  <span className="text-[#8391ae] font-normal">·</span>
                  <QuoteLogo symbol={selectedQuote.symbol} size={13} />
                  <span className="text-[#bcc6dc] font-normal">{selectedQuote.symbol}</span>
                </p>
                <p className="text-[11px] text-[#8391ae] line-clamp-2 leading-snug">{previewTagline}</p>
              </div>
            </div>
            <div className="space-y-1">
              <div className="flex items-center justify-between text-[10px] font-mono-num">
                <span className="text-slate-400">Shielded Curve Fill</span>
                <span className="text-emerald-300">0 / {targetRaiseInput || '0'} {selectedQuote.symbol} (0%)</span>
              </div>
              <div className="h-1.5 rounded-full bg-slate-900 overflow-hidden border border-slate-800">
                <div className="h-full w-2 rounded-full bg-gradient-to-r from-emerald-400 to-sky-400" />
              </div>
            </div>
          </div>
        </div>

        <div className="poodfun-card rounded-3xl p-5 space-y-4">
          <div className="flex items-center gap-2 text-emerald-300 text-xs font-semibold uppercase tracking-wider">
            <Shield className="h-4 w-4" />
            Immutable Poodfun Launch Blueprint
          </div>

          <div className="space-y-2 text-xs">
            <p className="text-slate-400 font-medium">Fixed 1,000,000,000 Token Supply Allocation</p>
            {[
              ['800M (80%)', 'PancakeSwap V2 Public Pool (LP burned immediately)', 'text-[#48dfa8]'],
              ['100M (10%)', 'Ghost LP Seeders (EIP-712 Stealth Notes · Guarded)', 'text-[#5cc8f5]'],
              ['80M (8%)', 'Community & Stealth Holder Rewards (Guarded)', 'text-[#f7f9ff]'],
              ['20M (2%)', 'Creator Linear Vesting (TokenDock · Guarded)', 'text-[#bcc6dc]'],
            ].map(([amt, desc, cls]) => (
              <div
                key={amt}
                className="flex items-start justify-between gap-3 rounded-xl bg-slate-950/65 border border-slate-800/75 px-3 py-2"
              >
                <span className="text-slate-400 leading-snug">{desc}</span>
                <span className={`font-mono-num font-semibold shrink-0 ${cls}`}>{amt}</span>
              </div>
            ))}
          </div>

          <div className="pt-3 border-t border-slate-800/80 space-y-2 text-xs">
            <p className="text-slate-400 font-medium">All-in-One Automatic 4% Trading Tax Engine</p>
            <div className="rounded-2xl bg-emerald-950/30 border border-emerald-400/20 p-3 space-y-1">
              <p className="font-semibold text-emerald-200">Phase 1 · Until 1.5× LP Principal Recouped</p>
              <p className="text-slate-300 leading-relaxed text-[11px]">
                80% Vault (60% Ghost Angels · 35% Creator · 5% Platform) + 15% Burn + 5% Flap Commission.
              </p>
            </div>
            <div className="rounded-2xl bg-sky-950/30 border border-sky-400/20 p-3 space-y-1">
              <p className="font-semibold text-sky-200">Phase 2 · Auto-Sunset (Permanent after 1.5×)</p>
              <p className="text-slate-300 leading-relaxed text-[11px]">
                Ghost Angel fee drops to 0% automatically: 45% Creator · 50% Community Pool · 5% Platform forever.
              </p>
            </div>
          </div>

          <ul className="pt-1 space-y-1.5 text-[11px] text-[#bcc6dc]">
            {[
              '80% supply immediately tradable in public V2 Pool (healthy holder distribution)',
              'Zero-friction 1-click Shielded Stealth Buy + background EIP-712 LP Ghost Notes',
              'ALL 200M TokenDock supply strictly capped <= 2.00%/24h of live V2 pool depth',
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
