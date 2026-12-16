'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Coins, Compass, FileCode2, Github, KeyRound, PlusCircle, Terminal, Wallet } from 'lucide-react';
import type { Address } from 'viem';
import {
  fetchAllLaunches,
  fetchUserBalances,
  getConnectedWalletClient,
  getInjectedProvider,
  shortAddr,
  type LaunchSnapshot,
} from '@/lib/chain';
import { loadStoredNotes, type StoredGhostNote } from '@/lib/poodfunCrypto';
import { toUserNotice, type UserNotice } from '@/lib/friendlyErrors';
import { NoticeBanner } from './NoticeBanner';
import { FaucetModal } from './FaucetModal';
import { ExploreView } from './ExploreView';
import { TerminalView } from './TerminalView';
import { GhostVaultView } from './GhostVaultView';
import { CreateLaunchView } from './CreateLaunchView';
import { FlapSpecView } from './FlapSpecView';

type TabKey = 'explore' | 'terminal' | 'vault' | 'create' | 'spec';

const NAV_ITEMS: { key: TabKey; label: string; icon: React.ReactNode }[] = [
  { key: 'explore', label: 'Explore', icon: <Compass className="h-3.5 w-3.5" /> },
  { key: 'terminal', label: 'Terminal', icon: <Terminal className="h-3.5 w-3.5" /> },
  { key: 'vault', label: 'Ghost Vault', icon: <KeyRound className="h-3.5 w-3.5" /> },
  { key: 'create', label: 'Create Launch', icon: <PlusCircle className="h-3.5 w-3.5" /> },
  { key: 'spec', label: 'Flap Spec', icon: <FileCode2 className="h-3.5 w-3.5" /> },
];

export function PoodfunApp() {
  const [tab, setTab] = useState<TabKey>('explore');
  const [launches, setLaunches] = useState<LaunchSnapshot[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedLauncher, setSelectedLauncher] = useState<string | null>(null);
  const [account, setAccount] = useState<Address | null>(null);
  const accountRef = useRef<Address | null>(null);
  const [balances, setBalances] = useState<Record<string, bigint>>({});
  const [notes, setNotes] = useState<StoredGhostNote[]>([]);
  const [faucetOpen, setFaucetOpen] = useState(false);
  const [notice, setNotice] = useState<UserNotice | null>(null);

  const refreshLaunches = useCallback(async () => {
    setLoading(true);
    try {
      const list = await fetchAllLaunches();
      setLaunches(list);
      setSelectedLauncher((prev) => prev || list[0]?.launcher || null);
    } catch (err) {
      setNotice(toUserNotice(err, 'Could not refresh BSC Testnet launches'));
    } finally {
      setLoading(false);
    }
  }, []);

  const refreshBalances = useCallback(async (addr?: Address | null) => {
    const target = addr ?? accountRef.current;
    if (!target) {
      setBalances({});
      return;
    }
    const b = await fetchUserBalances(target);
    setBalances(b);
  }, []);

  const syncAccount = useCallback(
    (acc: Address) => {
      accountRef.current = acc;
      setAccount((prev) => {
        if (prev?.toLowerCase() === acc.toLowerCase()) return prev;
        return acc;
      });
      refreshBalances(acc).catch(() => {});
    },
    [refreshBalances]
  );

  const refreshAll = useCallback(async () => {
    await Promise.all([refreshLaunches(), refreshBalances(accountRef.current)]);
  }, [refreshLaunches, refreshBalances]);

  useEffect(() => {
    setNotes(loadStoredNotes());
    refreshLaunches();

    const provider = getInjectedProvider();
    if (!provider) return;

    provider
      .request({ method: 'eth_accounts' })
      .then((accs) => {
        const arr = accs as Address[];
        if (arr && arr[0]) {
          accountRef.current = arr[0];
          setAccount(arr[0]);
          fetchUserBalances(arr[0]).then(setBalances).catch(() => {});
        }
      })
      .catch(() => {});

    const handleAccountsChanged = (accs: unknown) => {
      const arr = Array.isArray(accs) ? (accs as Address[]) : [];
      if (arr[0]) {
        accountRef.current = arr[0];
        setAccount(arr[0]);
        fetchUserBalances(arr[0]).then(setBalances).catch(() => {});
      } else {
        accountRef.current = null;
        setAccount(null);
        setBalances({});
      }
    };

    const handleChainChanged = () => {
      refreshLaunches();
      provider
        .request({ method: 'eth_accounts' })
        .then((accs) => {
          const arr = accs as Address[];
          if (arr[0]) {
            accountRef.current = arr[0];
            fetchUserBalances(arr[0]).then(setBalances).catch(() => {});
          }
        })
        .catch(() => {});
    };

    provider.on?.('accountsChanged', handleAccountsChanged);
    provider.on?.('chainChanged', handleChainChanged);

    return () => {
      provider.removeListener?.('accountsChanged', handleAccountsChanged);
      provider.removeListener?.('chainChanged', handleChainChanged);
    };
  }, [refreshLaunches]);

  // Only auto-dismiss calm success/info notifications; keep warnings/errors readable until dismissed
  useEffect(() => {
    if (!notice || notice.tone === 'error' || notice.tone === 'warning') return;
    const t = setTimeout(() => setNotice(null), 9000);
    return () => clearTimeout(t);
  }, [notice]);

  async function handleConnect() {
    try {
      const { account: acc } = await getConnectedWalletClient();
      accountRef.current = acc;
      setAccount(acc);
      await refreshBalances(acc);
      setNotice({
        tone: 'success',
        title: 'Wallet Connected on BSC Testnet',
        message: `Connected ${shortAddr(acc)} on BNB Smart Chain Testnet (Chain ID 97).`,
      });
    } catch (err) {
      setNotice(toUserNotice(err, 'Wallet connection failed'));
    }
  }

  function switchTab(next: TabKey) {
    setTab(next);
    if (typeof window !== 'undefined' && window.scrollY > 0) {
      window.scrollTo({ top: 0, behavior: 'auto' });
    }
  }

  function handleSelectLaunch(launcherAddr: string) {
    setSelectedLauncher(launcherAddr);
    switchTab('terminal');
  }

  return (
    <div className="min-h-screen flex flex-col">
      <header className="sticky top-0 z-40 border-b border-slate-800/80 bg-[#050912]/92 backdrop-blur-md">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 h-16 flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => switchTab('explore')}
            className="flex items-center gap-2.5 text-left group shrink-0"
          >
            <img
              src="/poodfun-logo-192.png"
              alt="Poodfun"
              className="h-9 w-9 rounded-xl border border-emerald-400/25 shadow-[0_0_24px_-8px_rgba(16,245,160,0.65)]"
            />
            <div>
              <span className="text-base font-bold tracking-tight text-white block leading-none">Poodfun</span>
              <span className="text-[10px] font-mono-num text-emerald-300/85 tracking-wide">poodfun.xyz</span>
            </div>
          </button>

          <nav
            aria-label="Primary navigation"
            className="hidden md:flex items-center gap-1 rounded-2xl border border-slate-800/90 bg-slate-950/75 p-1 shrink-0"
          >
            {NAV_ITEMS.map((item) => {
              const active = tab === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  aria-current={active ? 'page' : undefined}
                  onClick={() => switchTab(item.key)}
                  className={`inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-xl px-3.5 py-2 text-xs font-medium transition-colors duration-150 ${
                    active
                      ? 'bg-emerald-400/15 text-emerald-200 border border-emerald-400/30'
                      : 'text-slate-400 hover:text-white border border-transparent'
                  }`}
                >
                  {item.icon}
                  {item.label}
                  {item.key === 'vault' && notes.length > 0 && (
                    <span className="rounded-full bg-emerald-400/20 px-1.5 py-0.5 font-mono-num text-[10px] text-emerald-200">
                      {notes.length}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setFaucetOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-sky-400/25 bg-sky-400/10 px-3 py-2 text-xs font-medium text-sky-200 hover:bg-sky-400/15 transition"
            >
              <Coins className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Faucet</span>
            </button>

            <a
              href="https://github.com/123456ganz/poodfun"
              target="_blank"
              rel="noreferrer"
              aria-label="Poodfun GitHub Repository"
              className="hidden sm:inline-flex items-center justify-center rounded-xl border border-slate-800 bg-slate-900/70 p-2 text-slate-300 hover:border-emerald-400/40 hover:text-emerald-200 transition"
            >
              <Github className="h-4 w-4" />
            </a>

            <button
              type="button"
              onClick={handleConnect}
              className={`inline-flex items-center gap-2 rounded-xl px-3.5 py-2 text-xs font-semibold transition ${
                account
                  ? 'border border-emerald-400/35 bg-emerald-400/12 text-emerald-200 font-mono-num'
                  : 'poodfun-btn-primary'
              }`}
            >
              <Wallet className="h-3.5 w-3.5" />
              {account ? shortAddr(account) : 'Connect Wallet'}
            </button>
          </div>
        </div>

        <nav aria-label="Mobile navigation" className="flex md:hidden items-center gap-1 overflow-x-auto px-4 pb-2.5">
          {NAV_ITEMS.map((item) => {
            const active = tab === item.key;
            return (
              <button
                key={item.key}
                type="button"
                aria-current={active ? 'page' : undefined}
                onClick={() => switchTab(item.key)}
                className={`shrink-0 whitespace-nowrap inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium border transition-colors duration-150 ${
                  active
                    ? 'bg-emerald-400/15 text-emerald-200 border-emerald-400/30'
                    : 'text-slate-400 border-slate-800/70 bg-slate-950/60'
                }`}
              >
                {item.icon}
                {item.label}
                {item.key === 'vault' && notes.length > 0 && (
                  <span className="rounded-full bg-emerald-400/20 px-1.5 py-0.5 font-mono-num text-[10px] text-emerald-200">
                    {notes.length}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
      </header>

      <main className="mx-auto w-full max-w-7xl flex-1 px-4 sm:px-6 py-6 sm:py-8 space-y-5">
        {notice && <NoticeBanner notice={notice} onDismiss={() => setNotice(null)} />}

        {tab === 'explore' && (
          <ExploreView
            launches={launches}
            loading={loading}
            onSelectLaunch={handleSelectLaunch}
            onNavigate={(nextTab) => setTab(nextTab)}
            onOpenFaucet={() => setFaucetOpen(true)}
            onRefresh={refreshAll}
          />
        )}

        {tab === 'terminal' && (
          <TerminalView
            launches={launches}
            selectedLauncher={selectedLauncher}
            onSelectLaunch={(addr) => setSelectedLauncher(addr)}
            account={account}
            balances={balances}
            notes={notes}
            onAccountSynced={syncAccount}
            onRefreshAll={refreshAll}
            onNotify={setNotice}
            onNotesUpdated={setNotes}
            onOpenVault={() => setTab('vault')}
          />
        )}

        {tab === 'vault' && (
          <GhostVaultView
            notes={notes}
            launches={launches}
            onAccountSynced={syncAccount}
            onNotesUpdated={setNotes}
            onRefreshLaunches={refreshAll}
            onNotify={setNotice}
          />
        )}

        {tab === 'create' && (
          <CreateLaunchView
            onAccountSynced={syncAccount}
            onCreated={async (newLauncher) => {
              await refreshAll();
              if (newLauncher) setSelectedLauncher(newLauncher);
              setTab('terminal');
            }}
            onNotify={setNotice}
          />
        )}

        {tab === 'spec' && <FlapSpecView />}
      </main>

      <footer className="border-t border-slate-800/80 py-6 mt-10">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 flex flex-wrap items-center justify-between gap-4 text-xs text-slate-400">
          <div className="flex items-center gap-2.5">
            <img src="/poodfun-logo-192.png" alt="Poodfun" className="h-5 w-5 rounded-md" />
            <span className="font-semibold text-slate-200">Poodfun</span>
            <span>· Shielded Liquidity. Unbreakable Charts.</span>
          </div>
          <div className="flex items-center gap-4">
            <span className="font-mono-num text-[11px] text-emerald-300/90">BNB Chain Testnet · Chain ID 97</span>
            <button type="button" onClick={() => setTab('spec')} className="hover:text-white transition">
              Flap Pool Launch Spec
            </button>
            <a
              href="https://github.com/123456ganz/poodfun"
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 hover:text-emerald-300 transition"
            >
              <Github className="h-3.5 w-3.5" /> GitHub
            </a>
          </div>
        </div>
      </footer>

      <FaucetModal
        open={faucetOpen}
        onClose={() => setFaucetOpen(false)}
        account={account}
        balances={balances}
        onAccountSynced={syncAccount}
        onRefreshBalances={refreshBalances}
        onNotify={setNotice}
      />
    </div>
  );
}
