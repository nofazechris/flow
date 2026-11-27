import { contracts, explorerAddress, networkName } from '../config';
import { useDashboard } from '../context';
import { dateTime, short, usd } from '../format';
import { available } from '../model';
import { AllocationBar } from './shared';

const Address = ({ value }: { value: string | undefined }) => {
  if (!value) return <span className="muted">Not deployed</span>;
  const href = explorerAddress(value);
  return href ? <a className="mono" style={{ fontSize: 12.5 }} href={href} target="_blank" rel="noreferrer">{short(value)} ↗</a> : <span className="mono" style={{ fontSize: 12.5 }} title={value}>{short(value)}</span>;
};

export default function Vault() {
  const d = useDashboard();
  const { vault } = d;
  const history = d.activity.filter((a) => a.kind === 'reserve').slice(0, 6);
  return (
    <section className="col g20">
      <div className="head">
        <div className="col g6"><h2 className="title">Vault</h2><p className="muted">Your USDC in the FLOW vault contract{contracts.vault && <> <span className="mono" style={{ color: 'var(--text)' }}>{short(contracts.vault)}</span></>}. Only your wallet can withdraw it.</p></div>
        <div className="row g10 wrap"><button type="button" className="btn" onClick={() => d.open({ kind: 'withdraw' })}>↑ Withdraw</button><button type="button" className="btn primary" onClick={() => d.open({ kind: 'deposit' })}>↓ Deposit</button></div>
      </div>
      <div className="strip">
        <div><span className="eyebrow">Balance</span><span className="mid">{usd(vault.balance)}</span></div>
        <div><span className="eyebrow">Protected reserve</span><span className="mid green">{usd(vault.reserve)}</span></div>
        <div><span className="eyebrow">Available capital</span><span className="mid">{usd(available(vault.balance, vault.reserve))}</span></div>
        <div><span className="eyebrow">Outstanding approved</span><span className="mid amber">{usd(vault.committed)}</span></div>
        <div className="accent"><span className="eyebrow green">Withdrawable</span><span className="mid">{usd(vault.withdrawable)}</span></div>
      </div>
      <div className="card row wrap g10 mono muted" style={{ flexDirection: 'row', padding: '12px 16px', fontSize: 12 }}>
        <span className="faint">WITHDRAWABLE =</span><span>max(0, {usd(vault.balance)} − <span className="green">{usd(vault.reserve)}</span> − <span className="amber">{usd(vault.committed)}</span>) = <span style={{ color: 'var(--text)' }}>{usd(vault.withdrawable)}</span></span>
        <span className="grow" /><span className="faint">Enforced by the vault contract, not this interface.</span>
      </div>
      <div className="grid grid-2">
        <div className="card pad" style={{ gap: 16, padding: 20 }}>
          <div className="row between g12" style={{ alignItems: 'flex-start' }}><div className="col g4"><strong style={{ fontWeight: 500, fontSize: 15 }}>Reserve protection</strong><span className="muted" style={{ fontSize: 13 }}>Contract-enforced floor</span></div><button type="button" className="btn sm" onClick={() => d.open({ kind: 'reserve' })}>Adjust reserve</button></div>
          <AllocationBar />
          <p className="muted" style={{ fontSize: 13.5, lineHeight: 1.6 }}>The reserve is checked before every automated payment, and the vault checks it again on-chain. A payment that would take the balance below <span className="mono" style={{ color: 'var(--text)' }}>{usd(vault.reserve)}</span> is deferred, never partially sent.</p>
          <div className="col" style={{ borderTop: '1px solid var(--line)' }}>
            <span className="eyebrow faint" style={{ padding: '12px 0 6px' }}>Reserve history</span>
            {history.length === 0 && <span className="muted" style={{ fontSize: 13 }}>No reserve changes yet.</span>}
            {history.map((a) => (<button key={a.key} type="button" className="row between g12 link muted" style={{ padding: '8px 0', fontSize: 13 }} onClick={() => d.showTx(a)}><span>{a.title}</span><span className="mono faint" style={{ fontSize: 11.5 }}>{dateTime(a.time)}</span></button>))}
          </div>
        </div>
        <div className="card">
          <div className="card-head">Vault details</div>
          <div className="kv" style={{ paddingTop: 0 }}>
            <span>Vault contract</span><span><Address value={contracts.vault} /></span>
            <span>Asset</span><span>USDC</span>
            <span>Network</span><span>{networkName}</span>
            <span>Your account</span><span><Address value={d.account} /></span>
            <span>Callback controller</span><span><Address value={d.deployed ? vault.controller : undefined} /></span>
            <span>Reactive contract</span><span>{contracts.reactive ? <span className="mono" style={{ fontSize: 12.5 }}>{short(contracts.reactive)}</span> : 'Not connected'}</span>
            <span>Your wallet USDC</span><span className="mono">{d.walletUsdc === undefined ? '—' : usd(d.walletUsdc)}</span>
          </div>
        </div>
      </div>
    </section>
  );
}
