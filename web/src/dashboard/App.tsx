// Dashboard application: providers, sign-in gate, routing and shell.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useConnection, WagmiProvider } from 'wagmi';
import { disconnect, switchChain } from 'wagmi/actions';
import { wagmiConfig } from './chain';
import { chain, contracts, isLocal, isMainnet, networkName } from './config';
import { DashboardContext, type Dashboard, type ModalKind } from './context';
import { useActivity, useReactive, useVault, useWalletEth, useWalletUsdc } from './data';
import { short } from './format';
import { ModalHost } from './modals';
import { deriveObligations, NO_VAULT, type Activity as ActivityItem } from './model';
import ActivityPage, { TransactionDrawer } from './pages/Activity';
import Automation from './pages/Automation';
import Obligations, { ObligationDetail } from './pages/Obligations';
import Overview from './pages/Overview';
import Reports from './pages/Reports';
import { Help, Settings } from './pages/Settings';
import SignIn from './pages/SignIn';
import VaultPage from './pages/Vault';
import { ActivityRow, Logo, MAINNET_WARNING, NetworkSwitch, TestFundLinks } from './ui';
import './dashboard.css';

const queryClient = new QueryClient();

export default function App() {
  return (
    <WagmiProvider config={wagmiConfig}>
      <QueryClientProvider client={queryClient}>
        <div className="fx"><Gate /></div>
      </QueryClientProvider>
    </WagmiProvider>
  );
}

function useRoute() {
  const read = () => location.pathname.replace(/^\/app\/?/, '').replace(/\/$/, '');
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const onPop = () => setRoute(read());
    addEventListener('popstate', onPop);
    return () => removeEventListener('popstate', onPop);
  }, []);
  const go = useCallback((path: string) => {
    history.pushState(null, '', path ? `/app/${path}` : '/app');
    setRoute(path);
    scrollTo(0, 0);
  }, []);
  return [route, go] as const;
}

const NAV = [['', 'Overview', '◱'], ['obligations', 'Obligations', '☰'], ['vault', 'Vault', '▣'], ['automation', 'Automation', '◎'], ['activity', 'Activity', '≋']] as const;
const NAV2 = [['reports', 'Reports', '▤'], ['settings', 'Settings', '⚙'], ['help', 'Help & support', '?']] as const;

/** The connected wallet, as the navigation needs it. */
interface Account {
  address: `0x${string}`;
  disconnect: () => void;
}

function Gate() {
  const { address, chainId, status } = useConnection();
  // Keyed by address, so switching accounts never leaves the previous account's dialog or search behind.
  return address ? <Shell key={address} address={address} chainId={chainId} /> : <SignIn restoring={status === 'reconnecting'} />;
}

function Shell({ address, chainId }: { address: `0x${string}`; chainId: number | undefined }) {
  const vaultQuery = useVault(address);
  const activityQuery = useActivity(address);
  const reactiveQuery = useReactive(address);
  const walletUsdc = useWalletUsdc(address).data;
  const walletEth = useWalletEth(address).data;
  const [route, go] = useRoute();
  const [modal, setModal] = useState<ModalKind | null>(null);
  const [shown, setShown] = useState<ActivityItem | null>(null);
  const [search, setSearch] = useState('');
  const closeModal = useCallback(() => setModal(null), []);
  const closeDrawer = useCallback(() => setShown(null), []);
  const leave = useCallback(() => void disconnect(wagmiConfig), []);

  const deployed = !!contracts.vault;
  const vault = deployed ? vaultQuery.data : NO_VAULT;
  const activity = activityQuery.data;
  const reactive = reactiveQuery.data;
  const obligations = useMemo(() => {
    if (!vault) return [];
    // Reactive holds the id it is waiting on until it sees the payment or the rejection.
    return deriveObligations(vault, new Set(reactive?.inFlightId ? [reactive.inFlightId] : []));
  }, [vault, reactive]);

  const [section = '', id] = route.split('/');
  const title = [...NAV, ...NAV2].find(([p]) => p === section)?.[1] ?? 'Overview';
  const account: Account = { address, disconnect: leave };
  const wrongNetwork = chainId !== chain.id;
  // On the testnet, say where the free funds come from while the wallet lacks either kind.
  const needsTestFunds = !isMainnet && !isLocal && deployed && (walletEth === 0n || walletUsdc === 0n);

  const value: Dashboard | null = vault ? {
    deployed, vault, obligations, activity: activity ?? [], activityError: activityQuery.isError && !activity, reactive, account: address,
    walletUsdc, go, open: setModal, showTx: setShown, disconnect: leave,
  } : null;

  let content;
  if (!value) {
    content = vaultQuery.isError ? (
      <div className="empty" role="alert"><span className="eyebrow red">Cannot reach the vault</span><h3>No data from {networkName}.</h3><p>{isLocal ? 'The local test chain is not running. Start it with "npm run chain" in the web folder.' : 'The RPC endpoint did not respond, or no vault exists at the configured address. Retrying automatically.'}</p><button type="button" className="btn" onClick={() => vaultQuery.refetch()}>Try again</button></div>
    ) : (
      <><div className="grid grid-kpi">{[0, 1, 2, 3].map((i) => <div key={i} className="shimmer" style={{ height: 132 }} />)}</div><div className="shimmer row" style={{ height: 380, justifyContent: 'center' }}><span className="eyebrow faint">Reading vault state…</span></div></>
    );
  } else {
    content = section === 'obligations' ? (id && /^\d+$/.test(id) ? <ObligationDetail id={BigInt(id)} /> : <Obligations />)
      : section === 'vault' ? <VaultPage />
        : section === 'automation' ? <Automation />
          : section === 'activity' ? <ActivityPage search={search} onSearch={setSearch} />
            : section === 'reports' ? <Reports />
              : section === 'settings' ? <Settings />
                : section === 'help' ? <Help />
                  : <Overview />;
  }
  const detailName = id ? obligations.find((o) => String(o.id) === id)?.name : undefined;

  const page = (
    <>
      <div className="shell">
        <Sidebar section={section} account={account} onGo={go} />
        <main className="main">
          <TopBar
            title={title} detailName={detailName} account={account} activity={activity ?? []} onGo={go} onShowTx={setShown}
            onSearch={(s) => { setSearch(s); go('activity'); }}
          />
          {isMainnet && <div className="banner warn" role="note"><span>{MAINNET_WARNING}</span></div>}
          {!deployed && (
            <div className="banner warn" role="status">
              <span className="grow" style={{ flexBasis: 260 }}><strong style={{ fontWeight: 500 }}>No vault on {networkName} yet.</strong> Everything reads zero, and nothing can be sent until your vault is deployed.</span>
              <TestFundLinks />
            </div>
          )}
          {needsTestFunds && (
            <div className="banner warn" role="status">
              <span className="grow" style={{ flexBasis: 260 }}>To try FLOW here, your wallet needs free test ETH for network fees and test USDC to deposit.</span>
              <TestFundLinks />
            </div>
          )}
          {vault?.paused && <div className="banner warn" role="status"><span className="grow"><strong style={{ fontWeight: 500 }}>Automation paused.</strong> FLOW will not evaluate or execute obligations. Deposits and withdrawals still work.</span><button type="button" className="btn sm" onClick={() => setModal({ kind: 'pause' })}>Resume</button></div>}
          {wrongNetwork && <div className="banner warn" role="alert"><span className="grow">Your wallet is on a different network.</span><button type="button" className="btn sm" onClick={() => void switchChain(wagmiConfig, { chainId: chain.id }).catch(() => undefined)}>Switch to {networkName}</button></div>}
          {vault && vaultQuery.isError && <div className="banner bad" role="alert"><span className="grow"><strong style={{ fontWeight: 500 }}>Connection lost.</strong> Showing the last values read at block {vault.block.toString()}.</span></div>}
          <div className="content">{content}</div>
        </main>
        <nav className="tabs" aria-label="Sections">{NAV.map(([path, label, icon]) => <button key={path} type="button" aria-current={section === path ? 'page' : undefined} onClick={() => go(path)}><span aria-hidden="true">{icon}</span>{label}</button>)}</nav>
      </div>
      {value && modal && <ModalHost key={modal.kind} modal={modal} onClose={closeModal} />}
      {value && shown && <TransactionDrawer item={shown} onClose={closeDrawer} />}
    </>
  );
  return value ? <DashboardContext.Provider value={value}>{page}</DashboardContext.Provider> : page;
}

function Sidebar({ section, account, onGo }: { section: string; account: Account; onGo: (path: string) => void }) {
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('flow-sidebar') === 'collapsed');
  const toggle = () => { localStorage.setItem('flow-sidebar', collapsed ? 'open' : 'collapsed'); setCollapsed(!collapsed); };
  const list = (items: typeof NAV | typeof NAV2) => (
    <nav className="nav">
      {items.map(([path, label, icon]) => (
        <button key={path} type="button" title={label} aria-current={section === path ? 'page' : undefined} onClick={() => onGo(path)}>
          <span aria-hidden="true" style={{ width: 16, textAlign: 'center' }}>{icon}</span><span className="label">{label}</span>
        </button>
      ))}
    </nav>
  );
  return (
    <aside className={`side ${collapsed ? 'collapsed' : ''}`} aria-label="Main navigation">
      <div className="row between g8" style={{ padding: '0 6px', minHeight: 32 }}>
        <a href="/" aria-label="FLOW home" className="brand"><Logo /><span className="label">FLOW</span></a>
        {!collapsed && <button type="button" className="close" style={{ borderRadius: 8, width: 28, height: 28 }} onClick={toggle} aria-label="Collapse sidebar">‹</button>}
      </div>
      {list(NAV)}
      <div style={{ height: 1, background: 'var(--line)', margin: '0 6px' }} />
      {list(NAV2)}
      <div className="grow" />
      {collapsed && <button type="button" className="close" style={{ borderRadius: 8, width: '100%' }} onClick={toggle} aria-label="Expand sidebar">›</button>}
      <div className="row g10 label" style={{ padding: '10px 8px', border: '1px solid var(--line)', borderRadius: 12 }}>
        <span className="col g2"><span className="mono" style={{ fontSize: 12 }}>{short(account.address)}</span><span className="muted" style={{ fontSize: 11 }}>Your account</span></span>
      </div>
    </aside>
  );
}

function TopBar({ title, detailName, account, activity, onGo, onShowTx, onSearch }: {
  title: string; detailName?: string; account: Account; activity: ActivityItem[];
  onGo: (path: string) => void; onShowTx: (item: ActivityItem) => void; onSearch: (query: string) => void;
}) {
  const [menu, setMenu] = useState<'network' | 'notifications' | 'profile' | null>(null);
  const [query, setQuery] = useState('');
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    setCopied(false);
    if (!menu) return;
    const close = (e: Event) => { if (!(e.target as HTMLElement).closest('[data-menu]')) setMenu(null); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenu(null); };
    addEventListener('pointerdown', close);
    addEventListener('keydown', onKey);
    return () => { removeEventListener('pointerdown', close); removeEventListener('keydown', onKey); };
  }, [menu]);
  const jump = (path: string) => { setMenu(null); onGo(path); };
  return (
    <header className="top">
      <div className="col g2 grow">
        <span className="faint ellipsis" style={{ fontSize: 12 }}>Operating vault{detailName && ` / ${title}`}</span>
        <h1 className="ellipsis">{detailName ?? title}</h1>
      </div>
      <form className="search hide-mobile" style={{ height: 36, width: 'min(300px, 24vw)' }} onSubmit={(e) => { e.preventDefault(); onSearch(query); }}>
        <input className="grow" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search activity, tx…" aria-label="Search" />
      </form>
      <div data-menu="" className="hide-mobile" style={{ position: 'relative' }}>
        <button type="button" className="net" aria-label={`Network: ${networkName}`} aria-expanded={menu === 'network'} disabled={isLocal} onClick={() => setMenu(menu === 'network' ? null : 'network')}>
          <span className="swatch" style={{ width: 5, height: 5, borderRadius: '50%', background: isMainnet ? 'var(--green)' : 'var(--amber)' }} />{networkName}{!isLocal && <span aria-hidden="true">▾</span>}
        </button>
        {menu === 'network' && <div className="menu" style={{ padding: 12, gap: 8 }}><span className="muted" style={{ fontSize: 12 }}>Network</span><NetworkSwitch /></div>}
      </div>
      <div data-menu="" style={{ position: 'relative' }}>
        <button type="button" className="round" aria-label="Recent events" aria-expanded={menu === 'notifications'} onClick={() => setMenu(menu === 'notifications' ? null : 'notifications')}>♪</button>
        {menu === 'notifications' && (
          <div className="menu" style={{ width: 'min(360px, calc(100vw - 32px))', padding: 0, overflow: 'hidden' }}>
            <div className="card-head">Recent events<button type="button" className="link" onClick={() => jump('activity')}>View all</button></div>
            {activity.length === 0 && <div className="list-row static muted">No events yet.</div>}
            {activity.slice(0, 5).map((a) => <ActivityRow key={a.key} item={a} onOpen={(x) => { setMenu(null); onShowTx(x); }} />)}
          </div>
        )}
      </div>
      <div data-menu="" style={{ position: 'relative' }}>
        <button type="button" className="btn sm mono" aria-label="Account menu" aria-expanded={menu === 'profile'} onClick={() => setMenu(menu === 'profile' ? null : 'profile')}>{short(account.address)}</button>
        {menu === 'profile' && (
          <div className="menu">
            <button type="button" onClick={() => void navigator.clipboard.writeText(account.address).then(() => setCopied(true))}>{copied ? 'Address copied ✓' : 'Copy address'}</button>
            <button type="button" onClick={() => jump('settings')}>Settings</button>
            <button type="button" onClick={() => jump('reports')}>Reports</button>
            <button type="button" onClick={() => jump('help')}>Help &amp; support</button>
            <button type="button" className="red" onClick={() => { setMenu(null); account.disconnect(); }}>Disconnect wallet</button>
          </div>
        )}
      </div>
    </header>
  );
}
