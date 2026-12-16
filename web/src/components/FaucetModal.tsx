'use client';

import { useEffect, useState } from 'react';
import { Coins, ExternalLink, Loader2, Sparkles, X } from 'lucide-react';
import { zeroAddress, type Address } from 'viem';
import {
  BSCSCAN_BASE,
  QUOTE_TOKENS,
  fmtTokenWei,
  getConnectedWalletClient,
  safeWriteContract,
  waitForConfirmedReceipt,
  type QuoteTokenInfo,
} from '@/lib/chain';
import { ERC20_FAUCET_ABI } from '@/lib/abis';
import { toUserNotice, type UserNotice } from '@/lib/friendlyErrors';
import { QuoteLogo } from './QuoteLogo';

export function FaucetModal({
  open,
  onClose,
  account,
  balances,
  onAccountSynced,
  onRefreshBalances,
  onNotify,
}: {
  open: boolean;
  onClose: () => void;
  account: Address | null;
  balances: Record<string, bigint>;
  onAccountSynced: (acc: Address) => void;
  onRefreshBalances: (acc?: Address) => Promise<void>;
  onNotify: (n: UserNotice) => void;
}) {
  const [mintingSymbol, setMintingSymbol] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !mintingSymbol) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, mintingSymbol, onClose]);

  if (!open) return null;

  async function handleMint(q: QuoteTokenInfo) {
    if (q.address === zeroAddress || mintingSymbol !== null) return;
    setMintingSymbol(q.symbol);
    try {
      const { walletClient, account: activeAcc } = await getConnectedWalletClient();
      onAccountSynced(activeAcc);
      const hash = await safeWriteContract({
        walletClient,
        account: activeAcc,
        address: q.address,
        abi: ERC20_FAUCET_ABI,
        functionName: 'claimFaucet',
      });
      await waitForConfirmedReceipt(hash);
      await onRefreshBalances(activeAcc);
      onNotify({
        tone: 'success',
        title: `Minted ${q.drip ?? ''} ${q.symbol}`,
        message: 'Testnet quote tokens were credited to your wallet and are ready for Shielded LP deposits or V2 trading.',
      });
    } catch (err) {
      onNotify(toUserNotice(err, `Could not mint ${q.symbol}`));
    } finally {
      setMintingSymbol(null);
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="BSC Testnet Multi-Pair Faucet"
      onClick={(e) => {
        if (e.target === e.currentTarget && !mintingSymbol) onClose();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 backdrop-blur-md p-4"
    >
      <div className="poodfun-card w-full max-w-2xl rounded-3xl p-6 relative overflow-hidden">
        <div className="flex items-start justify-between gap-4 pb-4 border-b border-slate-800/80">
          <div>
            <div className="inline-flex items-center gap-1.5 rounded-full border border-emerald-400/25 bg-emerald-400/10 px-2.5 py-0.5 text-[11px] font-medium text-emerald-300 mb-2">
              <Sparkles className="h-3 w-3" />
              BSC Testnet Multi-Pair Faucet
            </div>
            <h3 className="text-lg font-semibold text-white">Mint Free Testnet Quote Pairs</h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Instant test liquidity for Stablecoins &amp; Ondo-mirrored Tokenized Stock pairs on Chain ID 97.
            </p>
          </div>
          <button
            type="button"
            disabled={mintingSymbol !== null}
            onClick={() => !mintingSymbol && onClose()}
            aria-label="Close faucet modal"
            className="rounded-xl p-2 text-slate-400 hover:bg-white/5 hover:text-white disabled:opacity-40 transition"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-3 max-h-[60vh] overflow-y-auto pr-1">
          {QUOTE_TOKENS.map((q) => {
            const bal = balances[q.symbol] ?? 0n;
            const isNative = q.address === zeroAddress;
            const isStock = q.category === 'STOCK_RWA';
            const busy = mintingSymbol === q.symbol;
            const anyBusy = mintingSymbol !== null;

            return (
              <div
                key={q.symbol}
                className="rounded-2xl border border-[#27324a] bg-[#0b101b] p-4 flex flex-col justify-between gap-3"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <QuoteLogo symbol={q.symbol} size={32} />
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-semibold text-[#f7f9ff]">{q.symbol}</span>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                            isStock
                              ? 'bg-[#5cc8f5]/15 text-[#5cc8f5] border border-[#5cc8f5]/25'
                              : isNative
                                ? 'bg-[#fbbf24]/15 text-[#fbbf24] border border-[#fbbf24]/25'
                                : 'bg-[#48dfa8]/15 text-[#48dfa8] border border-[#48dfa8]/25'
                          }`}
                        >
                          {isStock ? 'RWA Stock' : isNative ? 'Native Gas' : 'Stablecoin'}
                        </span>
                      </div>
                      <p className="text-[11px] text-[#8391ae] mt-0.5">{q.name}</p>
                    </div>
                  </div>
                  <span className="font-mono-num text-[11px] text-[#8391ae]">~${q.priceUsd}</span>
                </div>

                <div className="flex items-center justify-between pt-2 border-t border-slate-800/70">
                  <div>
                    <p className="text-[10px] uppercase tracking-wider text-slate-500">Your Balance</p>
                    <p className="font-mono-num text-sm font-semibold text-slate-100">
                      {account ? fmtTokenWei(bal, 4) : '—'}
                    </p>
                  </div>

                  {isNative ? (
                    <a
                      href="https://www.bnbchain.org/en/testnet-faucet"
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-emerald-400/40 hover:text-emerald-200 transition"
                    >
                      BNB Faucet <ExternalLink className="h-3 w-3" />
                    </a>
                  ) : (
                    <button
                      type="button"
                      disabled={anyBusy}
                      onClick={() => handleMint(q)}
                      className="poodfun-btn-primary inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs"
                    >
                      {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Coins className="h-3.5 w-3.5" />}
                      {busy ? 'Minting…' : `Mint ${q.drip ?? ''}`}
                    </button>
                  )}
                </div>

                {!isNative && (
                  <a
                    href={`${BSCSCAN_BASE}/address/${q.address}`}
                    target="_blank"
                    rel="noreferrer"
                    className="text-[10px] font-mono-num text-slate-500 hover:text-sky-300 truncate transition"
                  >
                    Contract: {q.address}
                  </a>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
