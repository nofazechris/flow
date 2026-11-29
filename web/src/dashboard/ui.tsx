// Small shared building blocks.
import { useEffect, useRef, type ReactNode } from 'react';
import { mountMiniEngine, type EngineMode } from '../engine/mini';
import type { TxState } from './actions';
import { explorerTx, network, switchNetwork } from './config';
import { dateTime, short, usd } from './format';
import { KIND_ICON, type Activity, type Status } from './model';

export const Logo = ({ size = 22 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
    <circle cx="12" cy="12" r="3.2" fill="#39B878" />
    <circle cx="12" cy="12" r="8.5" fill="none" stroke="#F2F4F0" strokeWidth="3" strokeDasharray="14.3 3.5" transform="rotate(-18.2 12 12)" />
  </svg>
);

export const Pill = ({ status }: { status: Status | 'Confirmed' | 'Rejected' | 'Pending' | 'Active' | 'Paused' | 'Failed' }) => (
  <span className={`pill ${status.toLowerCase().replace(/ /g, '-')}`}>{status}</span>
);

/** Shown wherever mainnet is selected. */
export const MAINNET_WARNING = 'Mainnet uses real USDC. These contracts are not audited and automation is funded for a limited number of payments, so use only small amounts you can afford to lose.';

export const NetworkSwitch = () => (
  <div className="chips" role="group" aria-label="Network">
    {([['mainnet', 'Mainnet'], ['testnet', 'Testnet']] as const).map(([id, label]) => (
      <button key={id} type="button" className="chip" aria-pressed={network === id} onClick={() => { if (network !== id) switchNetwork(id); }}>{label}</button>
    ))}
  </div>
);

/** Where the testnet's free money comes from: ETH pays the fees, USDC is what the vault holds. */
export const TestFundLinks = () => (
  <span className="row g8 wrap">
    <a className="btn sm" href="https://docs.base.org/get-started/get-funds" target="_blank" rel="noreferrer">Get test ETH ↗</a>
    <a className="btn sm" href="https://faucet.circle.com" target="_blank" rel="noreferrer">Get test USDC ↗</a>
  </span>
);

export const PageHead = ({ title, sub, children }: { title: string; sub: ReactNode; children?: ReactNode }) => (
  <div className="head">
    <div className="col g6">
      <h2 className="title">{title}</h2>
      <p className="muted">{sub}</p>
    </div>
    {children && <div className="row g10 wrap">{children}</div>}
  </div>
);

export const Empty = ({ eyebrow, title, children, actions }: { eyebrow: string; title: string; children: ReactNode; actions?: ReactNode }) => (
  <div className="empty">
    <span className="eyebrow">{eyebrow}</span>
    <h3>{title}</h3>
    <p>{children}</p>
    {actions && <div className="row g10 wrap">{actions}</div>}
  </div>
);

export function ActivityRow({ item, onOpen }: { item: Activity; onOpen: (a: Activity) => void }) {
  return (
    <button type="button" className="list-row cols-act" onClick={() => onOpen(item)}>
      <ActivityIcon item={item} />
      <span className="col g2">
        <span>{item.title}</span>
        <span className="muted ellipsis" style={{ fontSize: 12 }}>{item.desc}</span>
      </span>
      <span className="col g2" style={{ alignItems: 'flex-end' }}>
        <span className={`mono ${item.kind === 'deposit' ? 'green' : ''}`} style={{ fontSize: 13 }}>{activityAmount(item)}</span>
        <span className="mono faint" style={{ fontSize: 10.5, whiteSpace: 'nowrap' }}>{dateTime(item.time)}</span>
      </span>
    </button>
  );
}

export const ActivityIcon = ({ item }: { item: Activity }) => (
  <span className={`icon ${item.kind === 'failed' ? 'red' : item.kind === 'deposit' || item.kind === 'payment' ? 'green' : ''}`}>
    {KIND_ICON[item.kind]}
  </span>
);

export const activityAmount = (a: Activity) =>
  a.amount === undefined ? '—' : usd(a.amount, a.kind === 'deposit');

function useEscape(onClose: () => void) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [onClose]);
}

export function Modal({ title, onClose, children, variant = 'modal' }: { title: ReactNode; onClose: () => void; children: ReactNode; variant?: 'modal' | 'drawer' }) {
  useEscape(onClose);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    box.current?.querySelector<HTMLElement>('input, button:not(.close)')?.focus();
    return () => previous?.focus();
  }, []);
  return (
    <div className={`scrim ${variant === 'drawer' ? 'end' : ''}`} onClick={onClose}>
      <div ref={box} className={variant} role="dialog" aria-modal="true" aria-label={typeof title === 'string' ? title : 'Details'} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <span>{title}</span>
          <button type="button" className="close" onClick={onClose} aria-label="Close">×</button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function TxLink({ hash }: { hash: string }) {
  const href = explorerTx(hash);
  return href ? (
    <a className="mono green" style={{ fontSize: 12.5 }} href={href} target="_blank" rel="noreferrer">{short(hash)} · View on BaseScan ↗</a>
  ) : (
    <span className="mono muted" style={{ fontSize: 12.5 }} title={hash}>{short(hash)}</span>
  );
}

/** Wallet → pending → confirmed/failed. Success is shown only after a confirmed receipt. */
export function TxProgress({ tx, success, onClose, onRetry }: { tx: Exclude<TxState, { phase: 'idle' }>; success: ReactNode; onClose: () => void; onRetry: () => void }) {
  return (
    <div className="state" role="status">
      {tx.phase === 'wallet' && (<><span className="spinner" /><strong>Waiting for your wallet</strong><span className="muted">Approve the request to continue.</span></>)}
      {tx.phase === 'pending' && (<><span className="spinner" /><strong>Submitted — waiting for confirmation</strong><span className="muted">A submitted transaction is not final until it is confirmed on-chain.</span><TxLink hash={tx.hash} /></>)}
      {tx.phase === 'confirmed' && (<><span className="done">✓</span><strong>{success}</strong><TxLink hash={tx.hash} /><button type="button" className="btn" onClick={onClose}>Done</button></>)}
      {tx.phase === 'failed' && (<><span className="done bad">!</span><strong>Not completed</strong><span className="error" role="alert">{tx.error}</span>{tx.hash && <TxLink hash={tx.hash} />}<div className="row g10"><button type="button" className="btn ghost" onClick={onClose}>Close</button><button type="button" className="btn primary" onClick={onRetry}>Try again</button></div></>)}
    </div>
  );
}

export function EngineView({ mode }: { mode: EngineMode }) {
  const host = useRef<HTMLDivElement>(null);
  const engine = useRef<ReturnType<typeof mountMiniEngine> | null>(null);
  const latest = useRef(mode);
  latest.current = mode;
  useEffect(() => {
    try {
      engine.current = mountMiniEngine(host.current!);
      engine.current.setMode(latest.current);
    } catch (error) {
      console.warn('FLOW Engine unavailable', error); // the card still reports state in text
    }
    return () => {
      engine.current?.dispose();
      engine.current = null;
    };
  }, []);
  useEffect(() => engine.current?.setMode(mode), [mode]);
  return <div ref={host} className="engine-host" aria-hidden="true" />;
}
