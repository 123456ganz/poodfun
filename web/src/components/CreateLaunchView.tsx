'use client';

import { useRef, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  Clock,
  ImagePlus,
  Loader2,
  Shield,
  Sparkles,
  Upload,
  X,
  Zap,
} from 'lucide-react';
import { decodeEventLog, parseEther, zeroAddress, type Address } from 'viem';
import {
  DEPLOYED,
  QUOTE_TOKENS,
  fmtCompact,
  fmtTokenWei,
  getConnectedWalletClient,
  isDeployedAddress,
  publicClient,
  safeWriteContract,
  triggerHistorySync,
  waitForConfirmedReceipt,
  type QuoteTokenInfo,
} from '@/lib/chain';
import { ERC20_FAUCET_ABI, LAUNCHER_ABI, TESTNET_PORTAL_ABI } from '@/lib/abis';
import {
  addStoredNotes,
  autoSliceDeposit,
  createGhostNoteKeypair,
  downloadNotesReceipt,
  encodeLaunchConfigPayload,
  randomBytes32,
  type StoredGhostNote,
} from '@/lib/poodfunCrypto';
import { toUserNotice, type UserNotice } from '@/lib/friendlyErrors';
import { TokenAvatar } from './TokenAvatar';
import { QuoteLogo } from './QuoteLogo';
import { TelegramBrandIcon, WebsiteIcon, XBrandIcon } from './SocialIcons';

const PAIR_PRESETS: Record<string, string[]> = {
  tBNB: ['0.002', '0.005', '0.01'],
  tUSDT: ['100', '500', '2000'],
  tUSD1: ['100', '500', '2000'],
  tTSLAon: ['2', '10', '50'],
  tNVDAon: ['5', '20', '100'],
  tAAPLon: ['2', '10', '50'],
};

const MIN_VESTING_DAYS = 7;
const MAX_VESTING_DAYS = 365;

type VestingPreset = '7d' | '14d' | '30d' | '90d' | 'custom';

const VESTING_PRESETS: Array<{ id: VestingPreset; label: string; sub: string; days?: number }> = [
  { id: '7d', label: '7d Standard', sub: 'Min · Fastest', days: 7 },
  { id: '14d', label: '14d Growth', sub: '~3.57M/day', days: 14 },
  { id: '30d', label: '30d Long-Term', sub: '~1.67M/day', days: 30 },
  { id: '90d', label: '90d Diamond', sub: '~556K/day', days: 90 },
  { id: 'custom', label: 'Custom', sub: '≥ 7 days' },
];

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

    const size = 64;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas unavailable in this browser.');

    const side = Math.min(img.width, img.height);
    const sx = (img.width - side) / 2;
    const sy = (img.height - side) / 2;
    ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);

    // Audit HIGH-1: Keep on-chain data URI compact (<= 4,500 chars) so instantLaunchCoin stays super gas-efficient!
    for (const q of [0.68, 0.5, 0.35]) {
      const webp = canvas.toDataURL('image/webp', q);
      if (webp.startsWith('data:image/webp') && webp.length <= 4_500) return webp;
    }
    const jpeg = canvas.toDataURL('image/jpeg', 0.52);
    if (jpeg.length <= 6_000) return jpeg;
    throw new Error('Image is too complex after compression. Try a simpler PNG, JPG, or WebP file.');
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
  const [name, setName] = useState('');
  const [symbol, setSymbol] = useState('');
  const [tagline, setTagline] = useState('');
  const [image, setImage] = useState<string>('/tokens/poodg.png');
  const [isDraggingImg, setIsDraggingImg] = useState(false);
  const [twitter, setTwitter] = useState('');
  const [telegram, setTelegram] = useState('');
  const [website, setWebsite] = useState('');
  const [showSocials, setShowSocials] = useState(false);
  const [selectedQuote, setSelectedQuote] = useState<QuoteTokenInfo>(DEFAULT_QUOTE);
  const [targetRaiseInput, setTargetRaiseInput] = useState('0.005');
  const [vestingMode, setVestingMode] = useState<VestingPreset>('7d');
  const [customVestingDays, setCustomVestingDays] = useState('21');
  const [creatorNoteCount, setCreatorNoteCount] = useState<1 | 4 | 10>(1);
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

  async function processImageFile(file: File | undefined) {
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      onNotify({
        tone: 'warning',
        title: 'Invalid image file',
        message: 'Please select a PNG, JPG, or WebP token logo from your device.',
      });
      return;
    }
    try {
      const dataUri = await compressImageToDataUri(file);
      setImage(dataUri);
    } catch (err) {
      onNotify(toUserNotice(err, 'Could not process token logo'));
    }
  }

  async function handleFileSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    await processImageFile(file);
  }

  async function handleFileDrop(e: React.DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setIsDraggingImg(false);
    await processImageFile(e.dataTransfer.files?.[0]);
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
      if (new TextEncoder().encode(meta).length > 16_384) {
        onNotify({
          tone: 'warning',
          title: 'Metadata exceeds 16 KB on-chain cap',
          message: 'Use a smaller logo image or shorter tagline/social links before launching.',
        });
        return;
      }

      const parsedCustomDays = Number(customVestingDays.trim());
      const resolvedVestingDays =
        vestingMode === '7d'
          ? 7
          : vestingMode === '14d'
            ? 14
            : vestingMode === '30d'
              ? 30
              : vestingMode === '90d'
                ? 90
                : parsedCustomDays;

      if (
        !Number.isInteger(resolvedVestingDays) ||
        resolvedVestingDays < MIN_VESTING_DAYS ||
        resolvedVestingDays > MAX_VESTING_DAYS
      ) {
        onNotify({
          tone: 'warning',
          title: `Vesting duration must be ${MIN_VESTING_DAYS}–${MAX_VESTING_DAYS} days`,
          message: `Minimum vesting horizon is ${MIN_VESTING_DAYS} days to protect traders from sudden unlocks.`,
        });
        setSubmitting(false);
        return;
      }

      const payload = encodeLaunchConfigPayload({
        name: name.trim(),
        symbol: symbol.trim().toUpperCase(),
        meta,
        salt,
        quoteToken: selectedQuote.address,
        targetRaise: targetWei,
        saleDuration: BigInt(7 * 86400),
        vestingDuration: BigInt(resolvedVestingDays * 86400),
        epochDuration: BigInt(86400),
        vaultFactory: vaultFactoryAddr,
        platformTreasury: DEPLOYED.deployer as Address,
      });

      let newLauncher: Address | undefined;
      let launchedVault: Address | undefined;

      // 1-Click Instant V2 Launch: auto-generates uniform EIP-712 Stealth Ghost Notes in background
      const slices = autoSliceDeposit(targetWei, targetWei, creatorNoteCount);
      const generated = slices.map((amt) => ({ amt, kp: createGhostNoteKeypair() }));
      const isNative = selectedQuote.address.toLowerCase() === zeroAddress;

      // Audit LOW-1: Pre-check balances BEFORE requesting ERC-20 approve()!
      const nativeBal = await publicClient.getBalance({ address: account });
      const neededNative = isNative ? saltFee + targetWei : saltFee;
      if (nativeBal < neededNative) {
        onNotify({
          tone: 'warning',
          title: 'Insufficient tBNB for launch',
          message: `You need at least ${fmtTokenWei(neededNative, 4)} tBNB (+ gas) in your wallet to launch.`,
        });
        return;
      }
      if (!isNative) {
        const qBal = (await publicClient.readContract({
          address: selectedQuote.address,
          abi: ERC20_FAUCET_ABI,
          functionName: 'balanceOf',
          args: [account],
        })) as bigint;
        if (qBal < targetWei) {
          onNotify({
            tone: 'warning',
            title: `Insufficient ${selectedQuote.symbol} balance`,
            message: `Mint free ${selectedQuote.symbol} from the Testnet Faucet in the top bar before launching.`,
          });
          return;
        }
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

      // Automatically persist stealth LP Ghost Notes in Ghost Vault (zero manual setup)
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
        const { merged, persisted } = addStoredNotes(newStored);
        onNotesUpdated?.(merged);
        if (!persisted) {
          downloadNotesReceipt(newStored, `poodfun-${symbol.trim().toLowerCase()}-creator-notes-BACKUP.json`);
        }
      }

      onNotify({
        tone: 'success',
        title: `${name.trim()} ($${symbol.trim().toUpperCase()}) is LIVE on V2!`,
        message: `800M (80%) public V2 pool live with LP burned + ${generated.length} Creator Private Ghost Notes saved automatically in Revenue.`,
      });
      setName('');
      setSymbol('');
      setTagline('');
      setTwitter('');
      setTelegram('');
      setWebsite('');
      triggerHistorySync({ scope: 'all', force: true }).catch(() => {});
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
  const activeVestingDays =
    vestingMode === '7d'
      ? 7
      : vestingMode === '14d'
        ? 14
        : vestingMode === '30d'
          ? 30
          : vestingMode === '90d'
            ? 90
            : Math.max(MIN_VESTING_DAYS, Math.min(MAX_VESTING_DAYS, Math.floor(Number(customVestingDays) || MIN_VESTING_DAYS)));
  const creatorDailyVestedTokens = 50_000_000 / activeVestingDays;
  const creatorDailyEffectiveTokens = Math.min(creatorDailyVestedTokens, 4_000_000); // 25% of 2% of 800M open pool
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
              80% instant public V2 float (LP burned), clean 2.0% fee (50% Creator Private · 40% Trader Rewards · 10%
              Platform), true unlinked Private Buy Pool &amp; &le;2%/24h anti-dump guard.
            </p>
          </div>
        </div>

        {/* Token Artwork Direct File Uploader + Presets (Zero URL input) */}
        <div className="space-y-2.5">
          <span className="text-xs font-medium text-slate-300 block">Token Image / Artwork</span>
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDraggingImg(true);
            }}
            onDragLeave={() => setIsDraggingImg(false)}
            onDrop={handleFileDrop}
            className={`flex flex-col sm:flex-row items-start sm:items-center gap-4 rounded-2xl border p-4 transition-colors ${
              isDraggingImg
                ? 'border-[#52e3be] bg-[#52e3be]/10'
                : 'border-slate-800 bg-slate-950/60'
            }`}
          >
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
                className="w-full rounded-xl border border-dashed border-[#52e3be]/45 bg-[#52e3be]/[0.06] hover:bg-[#52e3be]/[0.12] px-4 py-3 text-left transition-colors flex items-center justify-between gap-3"
              >
                <span className="inline-flex items-center gap-2.5">
                  <span className="h-8 w-8 rounded-lg bg-[#52e3be]/15 text-[#52e3be] flex items-center justify-center shrink-0">
                    <Upload className="h-4 w-4" />
                  </span>
                  <span>
                    <span className="block text-xs font-semibold text-[#f7f9ff]">
                      Click to upload or drag &amp; drop logo
                    </span>
                    <span className="block text-[10.5px] text-[#8391ae]">
                      PNG, JPG, or WebP · Auto-compressed &amp; stored 100% on-chain
                    </span>
                  </span>
                </span>
                <span className="hidden sm:inline-flex items-center gap-1 rounded-lg border border-[#52e3be]/35 bg-[#52e3be]/15 px-2.5 py-1 text-[11px] font-medium text-[#9af4d8] shrink-0">
                  <ImagePlus className="h-3 w-3" /> Browse
                </span>
              </button>

              <div className="flex items-center gap-2">
                <span className="text-[10.5px] text-[#8391ae]">Or pick mascot:</span>
                <div className="flex items-center gap-1.5">
                  {ARTWORK_PRESETS.map((p) => (
                    <button
                      key={p.url}
                      type="button"
                      onClick={() => setImage(p.url)}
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

        {/* Collapsible Social Links Accordion with Modern Brand Icons */}
        <div className="rounded-2xl border border-[#27324a] bg-[#0b101b]/75 overflow-hidden transition-colors">
          <button
            type="button"
            onClick={() => setShowSocials((v) => !v)}
            aria-expanded={showSocials}
            className="w-full flex items-center justify-between gap-3 px-4 py-3 text-left hover:bg-white/[0.03] transition-colors"
          >
            <div className="flex items-center gap-2.5">
              <div className="flex items-center -space-x-1">
                <span className="h-6 w-6 rounded-full bg-[#192135] border border-[#2d3a55] text-[#f7f9ff] flex items-center justify-center">
                  <XBrandIcon className="h-3 w-3" />
                </span>
                <span className="h-6 w-6 rounded-full bg-[#29A9EB]/15 border border-[#29A9EB]/35 text-[#38bdf8] flex items-center justify-center">
                  <TelegramBrandIcon className="h-3 w-3" />
                </span>
                <span className="h-6 w-6 rounded-full bg-[#52e3be]/15 border border-[#52e3be]/35 text-[#52e3be] flex items-center justify-center">
                  <WebsiteIcon className="h-3 w-3" />
                </span>
              </div>
              <span className="text-xs font-semibold text-[#f7f9ff]">Social Links</span>
              {(() => {
                const count = [twitter, telegram, website].filter((v) => v.trim().length > 0).length;
                return count > 0 ? (
                  <span className="rounded-full bg-[#52e3be]/15 border border-[#52e3be]/35 px-2 py-0.5 font-mono-num text-[10px] font-semibold text-[#9af4d8]">
                    {count}/3 added
                  </span>
                ) : (
                  <span className="rounded-full bg-white/[0.04] border border-[#27324a] px-2 py-0.5 text-[10px] font-medium text-[#8391ae]">
                    Optional
                  </span>
                );
              })()}
            </div>
            <ChevronDown
              className={`h-4 w-4 text-[#8391ae] transition-transform duration-200 ${showSocials ? 'rotate-180 text-[#52e3be]' : ''}`}
            />
          </button>

          {showSocials && (
            <div className="px-4 pb-4 pt-2 border-t border-[#27324a]/70 grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <div className="space-y-1">
                <label htmlFor="poodfun-x" className="text-[10.5px] font-medium text-[#8391ae] block">
                  X (Twitter)
                </label>
                <div className="relative">
                  <span className="h-6 w-6 rounded-md bg-white/[0.06] text-[#f7f9ff] flex items-center justify-center absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none">
                    <XBrandIcon className="h-3 w-3" />
                  </span>
                  <input
                    id="poodfun-x"
                    type="text"
                    maxLength={240}
                    placeholder="https://x.com/..."
                    value={twitter}
                    onChange={(e) => setTwitter(e.target.value)}
                    className="poodfun-input w-full rounded-xl pl-10 pr-3 py-2 text-xs"
                  />
                </div>
              </div>

              <div className="space-y-1">
                <label htmlFor="poodfun-tg" className="text-[10.5px] font-medium text-[#8391ae] block">
                  Telegram
                </label>
                <div className="relative">
                  <span className="h-6 w-6 rounded-md bg-[#29A9EB]/15 text-[#38bdf8] flex items-center justify-center absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none">
                    <TelegramBrandIcon className="h-3.5 w-3.5" />
                  </span>
                  <input
                    id="poodfun-tg"
                    type="text"
                    maxLength={240}
                    placeholder="https://t.me/..."
                    value={telegram}
                    onChange={(e) => setTelegram(e.target.value)}
                    className="poodfun-input w-full rounded-xl pl-10 pr-3 py-2 text-xs"
                  />
                </div>
              </div>

              <div className="space-y-1">
                <label htmlFor="poodfun-web" className="text-[10.5px] font-medium text-[#8391ae] block">
                  Website
                </label>
                <div className="relative">
                  <span className="h-6 w-6 rounded-md bg-[#52e3be]/15 text-[#52e3be] flex items-center justify-center absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none">
                    <WebsiteIcon className="h-3.5 w-3.5" />
                  </span>
                  <input
                    id="poodfun-web"
                    type="text"
                    maxLength={240}
                    placeholder="https://..."
                    value={website}
                    onChange={(e) => setWebsite(e.target.value)}
                    className="poodfun-input w-full rounded-xl pl-10 pr-3 py-2 text-xs"
                  />
                </div>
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
              Initial V2 Pool Liquidity ({selectedQuote.symbol})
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

        <div className="space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-slate-300">
              20% TokenDock Vesting Horizon (Min {MIN_VESTING_DAYS}d · Guarded &le;2.00%/24h)
            </span>
            <span className="font-mono-num text-[11px] text-emerald-300">
              {activeVestingDays}d Linear
            </span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-1.5">
            {VESTING_PRESETS.map((p) => {
              const active = vestingMode === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setVestingMode(p.id)}
                  className={`rounded-xl border px-2 py-2 text-left transition ${
                    active
                      ? 'border-emerald-400/60 bg-emerald-400/14 text-emerald-100'
                      : 'border-slate-800 bg-slate-950/60 text-slate-400 hover:border-slate-700 hover:text-white'
                  }`}
                >
                  <span className="block text-[11.5px] font-semibold leading-tight">{p.label}</span>
                  <span className={`block text-[10px] mt-0.5 ${active ? 'text-emerald-300/90' : 'text-slate-500'}`}>
                    {p.sub}
                  </span>
                </button>
              );
            })}
          </div>

          {vestingMode === 'custom' && (
            <div className="flex items-center gap-2.5 rounded-xl border border-emerald-400/30 bg-emerald-400/[0.06] px-3 py-2">
              <label htmlFor="poodfun-custom-vesting" className="text-[11px] font-medium text-emerald-200 shrink-0">
                Custom Days ({MIN_VESTING_DAYS}–{MAX_VESTING_DAYS}):
              </label>
              <input
                id="poodfun-custom-vesting"
                type="number"
                min={MIN_VESTING_DAYS}
                max={MAX_VESTING_DAYS}
                step={1}
                value={customVestingDays}
                onChange={(e) => setCustomVestingDays(e.target.value)}
                className="poodfun-input w-24 rounded-lg px-2.5 py-1 text-xs font-mono-num"
              />
              <span className="text-[10.5px] text-slate-400">
                Strict minimum {MIN_VESTING_DAYS} days enforced on-chain
              </span>
            </div>
          )}

          <div className="rounded-xl border border-slate-800/90 bg-slate-950/70 px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <span className="inline-flex items-center gap-1.5 text-slate-300">
              <Clock className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
              Creator 50M unlocks ~
              <strong className="font-mono-num text-white">
                {fmtCompact(creatorDailyVestedTokens, 2)} ${previewSymbol}/day
              </strong>
              {creatorDailyVestedTokens > 4_000_000 && (
                <span className="text-emerald-300/90">
                  (guarded &le;{fmtCompact(creatorDailyEffectiveTokens, 1)}/day at open pool)
                </span>
              )}
            </span>
            <span className="text-slate-400">50% fee revenue stays instant</span>
          </div>
        </div>

        {/* Creator Private Ghost Notes Count (1 clean note by default instead of fragmented 20) */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-slate-300">
              Creator Private Ghost Notes (Can Split On-Chain Anytime)
            </span>
            <span className="font-mono-num text-[11px] text-sky-300">
              {fmtCompact(50_000_000 / creatorNoteCount, 1)} ${previewSymbol} / note
            </span>
          </div>
          <div className="grid grid-cols-3 gap-2">
            {(
              [
                [1, '1 Note (50M)', 'Cleanest · Max Claim'],
                [4, '4 Notes (12.5M × 4)', 'Multi-Wallet Ready'],
                [10, '10 Notes (5M × 10)', 'Granular Stealth'],
              ] as const
            ).map(([cnt, title, sub]) => {
              const active = creatorNoteCount === cnt;
              return (
                <button
                  key={cnt}
                  type="button"
                  onClick={() => setCreatorNoteCount(cnt)}
                  className={`rounded-xl border px-2.5 py-2 text-left transition ${
                    active
                      ? 'border-sky-400/55 bg-sky-400/12 text-sky-100'
                      : 'border-slate-800 bg-slate-950/60 text-slate-400 hover:border-slate-700 hover:text-white'
                  }`}
                >
                  <span className="block text-[11.5px] font-semibold">{title}</span>
                  <span className={`block text-[10px] mt-0.5 ${active ? 'text-sky-300/90' : 'text-slate-500'}`}>
                    {sub}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        <button
          type="submit"
          disabled={submitting || !isReady}
          className="poodfun-btn-primary w-full rounded-2xl py-3.5 text-sm inline-flex items-center justify-center gap-2"
        >
          {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Zap className="h-4 w-4" />}
          {!isReady
            ? 'Awaiting BSC Testnet Deployment'
            : submitting
              ? 'Launching Live V2 Pool…'
              : `Launch Coin Live V2 (${targetRaiseInput || '0'} ${selectedQuote.symbol} LP + 0.0001 tBNB)`}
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
                  <span className="inline-flex items-center gap-1 rounded-full bg-[#34d399]/15 border border-[#34d399]/30 px-2 py-0.5 text-[10px] font-medium text-[#34d399] shrink-0">
                    <CheckCircle2 className="h-2.5 w-2.5" /> Live V2
                  </span>
                </div>
                <p className="font-mono-num text-xs font-semibold text-[#48dfa8] inline-flex items-center gap-1.5">
                  <span>V2 Open MC: ${fmtCompact(v2OpenMcapUsd, 1)}</span>
                  <span className="text-[#8391ae] font-normal">·</span>
                  <QuoteLogo symbol={selectedQuote.symbol} size={13} />
                  <span className="text-[#bcc6dc] font-normal">{selectedQuote.symbol}</span>
                </p>
                <p className="text-[11px] text-[#8391ae] line-clamp-2 leading-snug">{previewTagline}</p>
                {(twitter.trim() || telegram.trim() || website.trim()) && (
                  <div className="flex items-center gap-1.5 pt-1">
                    {twitter.trim() && (
                      <span className="h-5 w-5 rounded-md bg-white/[0.06] text-[#f7f9ff] flex items-center justify-center">
                        <XBrandIcon className="h-2.5 w-2.5" />
                      </span>
                    )}
                    {telegram.trim() && (
                      <span className="h-5 w-5 rounded-md bg-[#29A9EB]/15 text-[#38bdf8] flex items-center justify-center">
                        <TelegramBrandIcon className="h-3 w-3" />
                      </span>
                    )}
                    {website.trim() && (
                      <span className="h-5 w-5 rounded-md bg-[#52e3be]/15 text-[#52e3be] flex items-center justify-center">
                        <WebsiteIcon className="h-3 w-3" />
                      </span>
                    )}
                  </div>
                )}
              </div>
            </div>
            <div className="space-y-1">
              <div className="flex items-center justify-between text-[10px] font-mono-num">
                <span className="text-slate-400">80% Public V2 Float · LP Burned</span>
                <span className="text-emerald-300">{targetRaiseInput || '0'} {selectedQuote.symbol} · Live</span>
              </div>
              <div className="h-1.5 rounded-full bg-slate-900 overflow-hidden border border-slate-800">
                <div className="h-full w-full rounded-full bg-gradient-to-r from-emerald-400 to-teal-300" />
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
            <p className="text-slate-400 font-medium">Fixed 1,000,000,000 Token Supply Allocation (80 / 15 / 5)</p>
            {[
              ['800M (80%)', 'PancakeSwap V2 Public Pool (LP burned permanently)', 'text-[#48dfa8]'],
              ['150M (15%)', 'Direct Trader Loyalty Rewards (TokenDock · Guarded)', 'text-[#5cc8f5]'],
              ['50M (5%)', 'Creator Private Vesting (EIP-712 Ghost Notes · Guarded)', 'text-[#f7f9ff]'],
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
            <p className="text-slate-400 font-medium">Clean 2.0% All-in-One Trading Fee Engine</p>
            <div className="rounded-2xl bg-emerald-950/30 border border-emerald-400/20 p-3 space-y-1">
              <p className="font-semibold text-emerald-200">85% On-Chain Privacy Vault (1.70% of Volume)</p>
              <p className="text-slate-300 leading-relaxed text-[11px]">
                50% Creator Private Revenue (Ghost Notes) · 40% Trader Fee Rewards (Direct + Pure ERC-4626 ZK) · 10% Platform.
              </p>
            </div>
            <div className="rounded-2xl bg-sky-950/30 border border-sky-400/20 p-3 space-y-1">
              <p className="font-semibold text-sky-200">10% Auto-Burn + 5% Flap Commission (0.30% of Volume)</p>
              <p className="text-slate-300 leading-relaxed text-[11px]">
                Permanent deflationary burn on every swap + native Flap Pool Launch infrastructure commission.
              </p>
            </div>
          </div>

          <ul className="pt-1 space-y-1.5 text-[11px] text-[#bcc6dc]">
            {[
              '80% supply immediately tradable in burned-LP V2 Pool (zero insider concentration)',
              'Groth16 ZK-SNARK Shielded Pool (Depth-16 Poseidon · whole-token deposits · encrypted change notes)',
              'ALL 200M TokenDock supply strictly capped <= 2.00%/24h with symmetric ±25%/day reserve clamp',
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
