import { formatEther } from 'viem';
import { contracts, isLocal, isMainnet, networkName, rpcUrl } from '../config';
import { useDashboard } from '../context';
import { useWalletEth } from '../data';
import { usd } from '../format';
import { NetworkSwitch, TestFundLinks } from '../ui';

const ethText = (wei: bigint) => {
  const [whole, fraction = ''] = formatEther(wei).split('.');
  const digits = fraction.slice(0, 5).replace(/0+$/, '');
  return `${whole}${digits ? `.${digits}` : ''} ETH`;
};

export function Settings() {
  const d = useDashboard();
  const eth = useWalletEth(d.account);
  const rows: [string, string][] = [
    ['Network', networkName], ['RPC endpoint', new URL(rpcUrl).host], ['Vault', contracts.vault ?? 'Not deployed'], ['USDC', contracts.usdc ?? '—'],
    ['Callback controller', d.deployed ? d.vault.controller : 'Not deployed'], ['Reactive contract', contracts.reactive ?? 'Not connected'],
  ];
  return (
    <section className="col g20">
      <h2 className="title">Settings</h2>
      <div className="card" style={{ maxWidth: 760 }}>
        <div className="card-head">Connected wallet</div>
        <div className="row between g12 wrap" style={{ padding: '16px 20px', borderTop: '1px solid var(--line)' }}>
          <span className="col g2"><span className="mono" style={{ fontSize: 12.5, overflowWrap: 'anywhere' }}>{d.account}</span><span className="muted" style={{ fontSize: 12.5 }}>Your account in the shared vault</span></span>
          <button type="button" className="btn danger sm" onClick={d.disconnect}>Disconnect</button>
        </div>
        <div className="kv" style={{ borderTop: '1px solid var(--line)' }}>
          <span>ETH on {networkName}</span><span className="mono">{eth.data !== undefined ? ethText(eth.data) : eth.isError ? 'Could not read' : '…'}</span>
          <span>USDC on {networkName}</span><span className="mono">{d.walletUsdc === undefined ? '…' : usd(d.walletUsdc)}</span>
        </div>
      </div>
      <div className="card" style={{ maxWidth: 760 }}>
        <div className="card-head">Contracts</div>
        {!isLocal && <div className="row between g12 wrap" style={{ padding: '14px 20px', borderTop: '1px solid var(--line)' }}><span className="muted" style={{ fontSize: 13 }}>Network</span><NetworkSwitch /></div>}
        <div className="kv" style={{ borderTop: '1px solid var(--line)' }}>{rows.map(([k, v]) => [<span key={k}>{k}</span>, <span key={k + 'v'} className="mono" style={{ fontSize: 12 }}>{v}</span>])}</div>
      </div>
    </section>
  );
}

export function Help() {
  const faq: [string, string][] = [
    ['What is the protected reserve?', 'A floor the vault enforces on-chain. Automated payments can never take the balance below it.'],
    ['Why is an obligation deferred?', 'Paying it now would breach the reserve. It stays approved and is re-evaluated on every deposit or reserve change.'],
    ['Who can move my funds?', 'Everyone shares one vault contract, but each wallet has its own account. Only you can withdraw yours, and only what is neither reserved nor committed. Automated settlement pays your approved obligations to their recorded recipients. Whoever deployed the contracts cannot move your money.'],
    ['How do repeating payments work?', 'Reactive Network\'s timer requests each payment when it falls due, usually within a few minutes. If your balance cannot cover a period, it stays owed and is paid when money arrives. Cancel the obligation to stop it.'],
    ['How does automation work?', 'Reactive Network watches the vault events and requests settlement through an authenticated callback. The vault re-checks every rule before paying.'],
  ];
  return (
    <section className="col g20">
      <h2 className="title">Help &amp; support</h2>
      {!isMainnet && !isLocal && (
        <div className="card col g10" style={{ maxWidth: 760, padding: '16px 20px' }}>
          <strong style={{ fontWeight: 500 }}>How do I get test funds?</strong>
          <span className="muted" style={{ lineHeight: 1.55 }}>Everything on this network is free. Get test ETH to pay network fees and test USDC to deposit, choosing Base Sepolia on each page.</span>
          <TestFundLinks />
        </div>
      )}
      <div className="card" style={{ maxWidth: 760 }}>
        {faq.map(([q, a], i) => (<div key={q} className="col g6" style={{ padding: '16px 20px', borderTop: i ? '1px solid var(--line)' : 0 }}><strong style={{ fontWeight: 500 }}>{q}</strong><span className="muted" style={{ lineHeight: 1.55 }}>{a}</span></div>))}
      </div>
    </section>
  );
}
