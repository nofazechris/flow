// The sign-in page: what /app shows until a wallet is connected. It lists the browser wallets that are actually
// installed (MetaMask, Phantom, Rabby…, discovered through EIP-6963) and offers nothing else.
import { useEffect, useState, useSyncExternalStore } from 'react';
import type { Connector } from 'wagmi';
import { connect, getConnectors, reconnect, watchConnectors } from 'wagmi/actions';
import { describeError } from '../actions';
import { wagmiConfig } from '../chain';
import { chain, isLocal, isMainnet, networkName } from '../config';
import { EngineView, Logo, MAINNET_WARNING, NetworkSwitch } from '../ui';

/** Wallets answer the discovery request almost immediately; this covers slow extension start-up. */
const DISCOVERY_MS = 400;

const INSTALL = [
  ['MetaMask', 'https://metamask.io/download/'],
  ['Phantom', 'https://phantom.com/download'],
  ['Rabby', 'https://rabby.io/'],
] as const;

function useWallets(): readonly Connector[] {
  const all = useSyncExternalStore(
    (onChange) => watchConnectors(wagmiConfig, { onChange }),
    () => getConnectors(wagmiConfig),
  );
  const discovered = all.filter((c) => c.id !== 'injected');
  if (discovered.length) return discovered;
  // Older wallets do not announce themselves but still inject `window.ethereum`.
  return 'ethereum' in window ? all.filter((c) => c.id === 'injected') : [];
}

export default function SignIn({ restoring }: { restoring: boolean }) {
  const wallets = useWallets();
  const [looking, setLooking] = useState(true);
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState('');

  // A wallet that was connected before comes back without asking again.
  useEffect(() => {
    let live = true;
    const timer = setTimeout(async () => {
      await reconnect(wagmiConfig).catch(() => undefined);
      if (live) setLooking(false);
    }, DISCOVERY_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, []);

  const start = async (connector: Connector) => {
    setBusy(connector.uid);
    setError('');
    try {
      await connect(wagmiConfig, { connector, chainId: chain.id });
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(undefined);
    }
  };

  return (
    <div className="connect">
      <div className="art">
        <a href="/" aria-label="FLOW home" className="brand" style={{ position: 'relative', zIndex: 1 }}><Logo />FLOW</a>
        <div style={{ position: 'absolute', inset: 0 }}><EngineView mode="idle" /></div>
        <div className="col g8" style={{ position: 'relative', pointerEvents: 'none' }}><h2 className="title">Your money has a job.</h2><p className="muted">Make sure it gets done.</p></div>
      </div>
      <main className="panel">
        <div className="col g16" style={{ width: 'min(400px, 100%)' }}>
          <span className="eyebrow green">{networkName}</span>
          <h1 className="title" style={{ margin: 0 }}>Connect your wallet</h1>
          <p className="muted" style={{ lineHeight: 1.55 }}>You sign every transaction yourself. FLOW never holds your keys.</p>
          {!isLocal && <NetworkSwitch />}
          {isMainnet && <div className="note warn">{MAINNET_WARNING} To try FLOW for free, choose Testnet.</div>}
          {looking || restoring ? (
            <p className="muted" role="status">Looking for your wallet…</p>
          ) : wallets.length === 0 ? (
            <>
              <p role="status" style={{ lineHeight: 1.55 }}>No wallet was found in this browser. Install one, then reload this page.</p>
              {INSTALL.map(([name, href]) => (
                <a key={name} className="option" href={href} target="_blank" rel="noreferrer"><span className="grow">Get {name}</span><span className="muted" aria-hidden="true">↗</span></a>
              ))}
              <p className="faint" style={{ fontSize: 12.5 }}>On a phone, open this page in your wallet app&apos;s built-in browser.</p>
            </>
          ) : (
            wallets.map((c) => (
              <button key={c.uid} type="button" className="option" disabled={!!busy} onClick={() => start(c)}>
                {c.icon && <img src={c.icon.trim()} alt="" width={28} height={28} />}
                <span className="grow">{c.id === 'injected' ? 'Browser wallet' : c.name}</span>
                <span className="muted">{busy === c.uid ? 'Check your wallet…' : '→'}</span>
              </button>
            ))
          )}
          {error && <span className="error" role="alert">{error}</span>}
          <a className="link muted" href="/" style={{ width: 'fit-content' }}>← Back to the landing page</a>
        </div>
      </main>
    </div>
  );
}
