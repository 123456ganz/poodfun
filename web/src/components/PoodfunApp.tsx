'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { BarChart3, BookOpen, Coins, Compass, Gift, Github, Plus, Wallet } from 'lucide-react';
import type { Address } from 'viem';
import {
  fetchAllLaunches,
  fetchUserBalances,
  getConnectedWalletClient,
  getInjectedProvider,
  loadCachedLaunches,
  saveCachedLaunches,
  shortAddr,
  type LaunchSnapshot,
} from '@/lib/chain';
import { loadStoredNotes, type StoredGhostNote } from '@/lib/poodfunCrypto';
import { ZK_NOTES_STORAGE_KEY, ZK_NOTES_UPDATED_EVENT, loadStoredZkNotes } from '@/lib/zkProver';
import { toUserNotice, type UserNotice } from '@/lib/friendlyErrors';
import { NoticeBanner } from './NoticeBanner';
import { FaucetModal } from './FaucetModal';
import { ExploreView } from './ExploreView';
import { TerminalView } from './TerminalView';
import { RevenueView } from './RevenueView';
import { RewardsView } from './RewardsView';
import { CreateLaunchView } from './CreateLaunchView';
import { DocsView } from './DocsView';

type TabKey = 'explore' | 'terminal' | 'revenue' | 'rewards' | 'create' | 'docs';

const NAV_ITEMS: { key: TabKey; label: string; icon: React.ReactNode }[] = [
  { key: 'explore', label: 'Discover', icon: <Compass className="h-3.5 w-3.5" /> },
  { key: 'revenue', label: 'Revenue', icon: <BarChart3 className="h-3.5 w-3.5" /> },
  { key: 'rewards', label: 'Rewards', icon: <Gift className="h-3.5 w-3.5" /> },
  { key: 'docs', label: 'Docs', icon: <BookOpen className="h-3.5 w-3.5" /> },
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
  const [privateCount, setPrivateCount] = useState(0);
  const [faucetOpen, setFaucetOpen] = useState(false);
  const [notice, setNotice] = useState<UserNotice | null>(null);

  const refreshLaunches = useCallback(async () => {
    setLoading(true);
    try {
      const list = await fetchAllLaunches();
      setLaunches(list);
      saveCachedLaunches(list);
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
    setPrivateCount(loadStoredZkNotes().filter((n) => !n.spent).length);
    await Promise.all([refreshLaunches(), refreshBalances(accountRef.current)]);
  }, [refreshLaunches, refreshBalances]);

  useEffect(() => {
    setNotes(loadStoredNotes());
    setPrivateCount(loadStoredZkNotes().filter((n) => !n.spent).length);
    const onStorageSync = (ev: Event) => {
      if (ev instanceof StorageEvent && ev.key && ev.key !== ZK_NOTES_STORAGE_KEY && ev.key !== 'poodfun_ghost_notes_v3') return;
      setNotes(loadStoredNotes());
      setPrivateCount(loadStoredZkNotes().filter((n) => !n.spent).length);
    };
    window.addEventListener('storage', onStorageSync);
    window.addEventListener(ZK_NOTES_UPDATED_EVENT, onStorageSync);
    const cached = loadCachedLaunches();
    if (cached.length > 0) {
      setLaunches(cached);
      setSelectedLauncher((prev) => prev || cached[0]?.launcher || null);
      setLoading(false);
    }
    refreshLaunches();

    const provider = getInjectedProvider();
    if (!provider) {
      return () => {
        window.removeEventListener('storage', onStorageSync);
        window.removeEventListener(ZK_NOTES_UPDATED_EVENT, onStorageSync);
      };
    }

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
      window.removeEventListener('storage', onStorageSync);
      window.removeEventListener(ZK_NOTES_UPDATED_EVENT, onStorageSync);
      provider.removeListener?.('accountsChanged', handleAccountsChanged);
      provider.removeListener?.('chainChanged', handleChainChanged);
    };
  }, [refreshLaunches]);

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
      {/* Ultra-clean flat sticky obsidian HUD navbar (68px) */}
      <header className="sticky top-0 z-50 border-b border-[#252a3b] bg-[#080a10]/88 backdrop-blur-xl">
        <div className="mx-auto max-w-[1440px] px-4 sm:px-6 h-[68px] flex items-center justify-between gap-4">
          <div className="flex items-center gap-6 min-w-0">
            <button
              type="button"
              onClick={() => switchTab('explore')}
              className="flex items-center gap-2.5 text-left shrink-0 group"
            >
              <img
                src="/poodfun-logo-192.png"
                alt="Poodfun"
                className="h-8 w-8 sm:h-9 sm:w-9 object-contain drop-shadow-[0_2px_10px_rgba(82,227,190,0.28)] transition-transform group-hover:scale-105"
              />
              <span className="text-[17px] sm:text-[19px] font-semibold tracking-[-0.04em] text-[#f5f7ff] leading-none">
                poodfun
              </span>
            </button>

            <nav aria-label="Primary navigation" className="hidden md:flex items-center gap-1 shrink-0">
              {NAV_ITEMS.map((item) => {
                const active = tab === item.key;
                return (
                  <button
                    key={item.key}
                    type="button"
                    aria-current={active ? 'page' : undefined}
                    onClick={() => switchTab(item.key)}
                    className={`inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-full px-3.5 py-2 text-[13.5px] font-medium transition-colors duration-150 ${
                      active
                        ? 'bg-[#34d399]/14 text-[#6ee7b7]'
                        : 'text-[#b9c0d4] hover:text-[#f5f7ff] hover:bg-white/[0.04]'
                    }`}
                  >
                    {item.icon}
                    {item.label}
                    {item.key === 'rewards' && notes.length + privateCount > 0 && (
                      <span className="rounded-full bg-[#34d399]/20 px-1.5 py-0.5 font-mono-num text-[10px] text-[#6ee7b7]">
                        {notes.length + privateCount}
                      </span>
                    )}
                  </button>
                );
              })}
            </nav>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setFaucetOpen(true)}
              aria-label="Testnet Faucet"
              className="inline-flex items-center gap-1.5 h-9 rounded-full border border-[#252a3b] bg-[#10131d] px-2.5 sm:px-3 text-xs font-medium text-[#b9c0d4] hover:border-[#3b435c] hover:text-[#f5f7ff] transition-colors"
            >
              <Coins className="h-3.5 w-3.5 text-[#38bdf8]" />
              <span className="hidden sm:inline">Faucet</span>
            </button>

            <button
              type="button"
              onClick={() => switchTab('create')}
              className={`inline-flex items-center gap-1 h-9 rounded-full border px-3 sm:px-3.5 text-[12.5px] sm:text-[13px] font-medium whitespace-nowrap transition-colors ${
                tab === 'create'
                  ? 'border-[#34d399]/50 bg-[#34d399]/14 text-[#6ee7b7]'
                  : 'border-[#2f364c] bg-white/[0.04] text-[#f5f7ff] hover:bg-white/[0.08] hover:border-[#444e6b]'
              }`}
            >
              <Plus className="h-3.5 w-3.5" />
              Create
            </button>

            <a
              href="https://github.com/123456ganz/poodfun"
              target="_blank"
              rel="noreferrer"
              aria-label="Poodfun GitHub Repository"
              className="hidden sm:inline-flex items-center justify-center h-9 w-9 rounded-full border border-[#252a3b] bg-[#10131d] text-[#b9c0d4] hover:border-[#3b435c] hover:text-[#f5f7ff] transition-colors"
            >
              <Github className="h-4 w-4" />
            </a>

            <button
              type="button"
              onClick={handleConnect}
              className={`inline-flex items-center gap-1.5 h-9 rounded-full px-3 sm:px-4 text-[12.5px] sm:text-[13px] whitespace-nowrap transition ${
                account
                  ? 'border border-[#34d399]/40 bg-[#34d399]/12 text-[#6ee7b7] font-mono-num font-medium'
                  : 'poodfun-pearl-btn'
              }`}
            >
              <Wallet className="h-3.5 w-3.5" />
              {account ? shortAddr(account) : 'Connect'}
            </button>
          </div>
        </div>

        {/* Mobile navigation */}
        <nav aria-label="Mobile navigation" className="flex md:hidden items-center gap-1 overflow-x-auto px-4 pb-2.5">
          {NAV_ITEMS.map((item) => {
            const active = tab === item.key;
            return (
              <button
                key={item.key}
                type="button"
                aria-current={active ? 'page' : undefined}
                onClick={() => switchTab(item.key)}
                className={`shrink-0 whitespace-nowrap inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium transition-colors duration-150 ${
                  active ? 'bg-[#34d399]/14 text-[#6ee7b7]' : 'text-[#b9c0d4] bg-[#10131d] border border-[#252a3b]'
                }`}
              >
                {item.icon}
                {item.label}
                {item.key === 'rewards' && notes.length + privateCount > 0 && (
                  <span className="rounded-full bg-[#34d399]/20 px-1.5 py-0.5 font-mono-num text-[10px] text-[#6ee7b7]">
                    {notes.length + privateCount}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
      </header>

      <main className="mx-auto w-full max-w-[1440px] flex-1 px-4 sm:px-6 py-4 sm:py-5 space-y-4">
        {notice && <NoticeBanner notice={notice} onDismiss={() => setNotice(null)} />}

        {tab === 'explore' && (
          <ExploreView
            launches={launches}
            loading={loading}
            onSelectLaunch={handleSelectLaunch}
            onNavigate={(nextTab) => switchTab(nextTab)}
            onOpenFaucet={() => setFaucetOpen(true)}
            onRefresh={refreshAll}
          />
        )}

        {tab === 'terminal' && (
          <TerminalView
            launches={launches}
            selectedLauncher={selectedLauncher}
            onSelectLaunch={(addr) => setSelectedLauncher(addr)}
            onBackToDiscover={() => switchTab('explore')}
            account={account}
            balances={balances}
            notes={notes}
            onAccountSynced={syncAccount}
            onRefreshAll={refreshAll}
            onNotify={setNotice}
            onNotesUpdated={setNotes}
            onOpenVault={() => switchTab('rewards')}
          />
        )}

        {tab === 'revenue' && (
          <RevenueView
            launches={launches}
            account={account}
            onAccountSynced={syncAccount}
            onSelectLaunch={handleSelectLaunch}
            onOpenRewards={() => switchTab('rewards')}
            onRefreshAll={refreshAll}
            onNotify={setNotice}
          />
        )}

        {tab === 'rewards' && (
          <RewardsView
            notes={notes}
            launches={launches}
            account={account}
            onAccountSynced={syncAccount}
            onNotesUpdated={setNotes}
            onRefreshLaunches={refreshAll}
            onSelectLaunch={handleSelectLaunch}
            onNotify={setNotice}
          />
        )}

        {tab === 'create' && (
          <CreateLaunchView
            onAccountSynced={syncAccount}
            onNotesUpdated={setNotes}
            onCreated={async (newLauncher) => {
              await refreshAll();
              if (newLauncher) setSelectedLauncher(newLauncher);
              switchTab('terminal');
            }}
            onNotify={setNotice}
          />
        )}

        {tab === 'docs' && <DocsView />}
      </main>

      <footer className="border-t border-[#252a3b] py-5 mt-8">
        <div className="mx-auto max-w-[1440px] px-4 sm:px-6 flex flex-wrap items-center justify-between gap-4 text-xs text-[#7e869f]">
          <div className="flex items-center gap-2">
            <img src="/poodfun-logo-192.png" alt="Poodfun" className="h-5 w-5 object-contain" />
            <span className="font-semibold text-[#f5f7ff] tracking-tight">poodfun</span>
            <span>· Shielded Liquidity. Unbreakable Charts.</span>
          </div>
          <div className="flex items-center gap-4">
            <span className="font-mono-num text-[11px] text-[#34d399]">BNB Chain Testnet · Chain ID 97</span>
            <button type="button" onClick={() => switchTab('docs')} className="hover:text-[#f5f7ff] transition-colors">
              Protocol Docs
            </button>
            <a
              href="https://github.com/123456ganz/poodfun"
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 hover:text-[#6ee7b7] transition-colors"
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
