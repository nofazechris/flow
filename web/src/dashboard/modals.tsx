// Transaction forms: deposit, withdraw, reserve, create obligation and confirmations.
import { useState, type FormEvent } from 'react';
import { getAddress, isAddress } from 'viem';
import { useTx, vaultActions } from './actions';
import { contracts, isLocal, isMainnet, networkName } from './config';
import { useDashboard, type ModalKind } from './context';
import { byteLength, dateTime, parseUsd, plainAmount, short, usd } from './format';
import { available, deriveObligations, priorityValue, repeatLabel, REPEATS, type Priority } from './model';
import { Modal, Pill, TestFundLinks, TxProgress } from './ui';

// A bill repeating every few minutes would use up the shared mainnet automation deposit, so it is offered only
// for testing.
const repeats = isMainnet ? REPEATS.filter((r) => r.seconds !== 300) : REPEATS;

const NotDeployed = () =><div className="note warn">Your vault is not deployed yet, so this cannot be sent.</div>;

const DeployNotice = () => (useDashboard().deployed ? null : <NotDeployed />);

function DepositModal({ onClose }: { onClose: () => void }) {
  const { deployed, vault, walletUsdc, account } = useDashboard();
  const { tx, run, reset } = useTx();
  const [input, setInput] = useState('');
  const [review, setReview] = useState(false);
  const amount = parseUsd(input);
  const error = !input ? '' : amount === null ? 'Enter an amount with up to 6 decimals.' : amount === 0n ? 'Amount must be above zero.'
    : walletUsdc !== undefined && amount > walletUsdc ? 'That is more USDC than your wallet holds.' : '';
  const valid = !!amount && !error;
  const after = vault.balance + (amount ?? 0n);

  return (
    <Modal title="Add funds" onClose={onClose}>
      {tx.phase !== 'idle' ? (
        <TxProgress tx={tx} onClose={onClose} onRetry={reset} success={`${usd(amount ?? 0n)} deposited`} />
      ) : !review ? (
        <form className="modal-body" onSubmit={(e) => { e.preventDefault(); if (valid) setReview(true); }}>
          <div className="row between wrap g8 muted" style={{ fontSize: 13 }}>
            <span>From {short(account)}</span>
            <span>Wallet: <span className="mono" style={{ color: 'var(--text)' }}>{walletUsdc === undefined ? '—' : usd(walletUsdc)}</span></span>
          </div>
          <label className="input money"><span className="muted">$</span><input value={input} onChange={(e) => setInput(e.target.value)} inputMode="decimal" placeholder="0" aria-label="Deposit amount" /><span className="faint" style={{ fontSize: 12 }}>USDC</span></label>
          {error && <span className="error">{error}</span>}
          {!isMainnet && !isLocal && <div className="row between wrap g8"><span className="muted" style={{ fontSize: 13 }}>Need test funds?</span><TestFundLinks /></div>}
          <div className="box">
            <div><span className="muted">Supported asset</span><span>USDC · {networkName}</span></div>
            <div><span className="muted">New balance</span><span className="mono">{usd(after)}</span></div>
            <div><span className="muted">New available capital</span><span className="mono green">{usd(available(after, vault.reserve))}</span></div>
          </div>
          <button type="submit" className="btn primary lg" disabled={!valid}>Review deposit</button>
        </form>
      ) : (
        <div className="modal-body">
          <div className="col g6" style={{ alignItems: 'center' }}><span className="eyebrow">You&apos;re depositing</span><span className="mono" style={{ fontSize: 40 }}>{usd(amount!)}</span></div>
          <div className="note">Calls <span className="mono">FlowVault.deposit()</span> and credits your account. Your wallet asks you to approve the USDC first (if needed), then to confirm the deposit. The deposit event is what lets FLOW re-evaluate your obligations.</div>
          {!deployed && <NotDeployed />}
          <div className="row g10"><button type="button" className="btn ghost lg grow" onClick={() => setReview(false)}>Back</button><button type="button" className="btn primary lg grow" disabled={!deployed} onClick={() => run(() => vaultActions.deposit(amount!))}>Confirm in wallet</button></div>
        </div>
      )}
    </Modal>
  );
}

function WithdrawModal({ onClose }: { onClose: () => void }) {
  const { deployed, vault, account } = useDashboard();
  const { tx, run, reset } = useTx();
  const [input, setInput] = useState('');
  const amount = parseUsd(input);
  const max = vault.withdrawable;
  const error = !input ? '' : amount === null || amount === 0n ? 'Enter an amount above zero.' : amount > max ? `The most you can withdraw is ${usd(max)}.` : '';

  return (
    <Modal title="Withdraw" onClose={onClose}>
      {tx.phase !== 'idle' ? (
        <TxProgress tx={tx} onClose={onClose} onRetry={reset} success={`${usd(amount ?? 0n)} withdrawn`} />
      ) : (
        <form className="modal-body" onSubmit={(e) => { e.preventDefault(); if (amount && !error) void run(() => vaultActions.withdraw(amount)); }}>
          <div className="box">
            <div><span className="muted">Current balance</span><span className="mono">{usd(vault.balance)}</span></div>
            <div><span className="muted">Protected reserve</span><span className="mono green">− {usd(vault.reserve)}</span></div>
            <div><span className="muted">Outstanding commitments</span><span className="mono amber">− {usd(vault.committed)}</span></div>
            <div><span>Maximum withdrawable</span><span className="mono">{usd(max)}</span></div>
          </div>
          <DeployNotice />
          {!deployed ? null : max === 0n ? (
            <div className="note warn">Nothing is withdrawable right now — every dollar is protected by your reserve or committed to approved obligations. Cancel an obligation or lower your reserve to free funds.</div>
          ) : (
            <>
              <label className="input money"><span className="muted">$</span><input value={input} onChange={(e) => setInput(e.target.value)} inputMode="decimal" placeholder="0" aria-label="Withdrawal amount" /><button type="button" className="chip" onClick={() => setInput(plainAmount(max))}>MAX</button></label>
              {error && <span className="error">{error}</span>}
              <span className="muted" style={{ fontSize: 13 }}>Sent to your wallet {short(account)}.</span>
              <button type="submit" className="btn primary lg" disabled={!amount || !!error}>Confirm in wallet</button>
            </>
          )}
        </form>
      )}
    </Modal>
  );
}

function ReserveModal({ onClose }: { onClose: () => void }) {
  const { deployed, vault } = useDashboard();
  const { tx, run, reset } = useTx();
  const [input, setInput] = useState(plainAmount(vault.reserve));
  const amount = parseUsd(input);
  const changed = amount !== null && amount !== vault.reserve;
  const preview = changed
    ? deriveObligations({ ...vault, reserve: amount }).filter((o) => o.state === 'Eligible' || o.state === 'Deferred')
    : [];

  return (
    <Modal title="Protected reserve" onClose={onClose}>
      {tx.phase !== 'idle' ? (
        <TxProgress tx={tx} onClose={onClose} onRetry={reset} success={`Reserve set to ${usd(vault.reserve)}`} />
      ) : (
        <form className="modal-body" onSubmit={(e) => { e.preventDefault(); if (changed) void run(() => vaultActions.setReserve(amount)); }}>
          <p className="muted" style={{ lineHeight: 1.55 }}>Current reserve <span className="mono" style={{ color: 'var(--text)' }}>{usd(vault.reserve)}</span>. Automated payments can never take your balance below the reserve.</p>
          <label className="input money"><span className="muted">$</span><input value={input} onChange={(e) => setInput(e.target.value)} inputMode="decimal" aria-label="New reserve" /><span className="faint" style={{ fontSize: 12 }}>USDC</span></label>
          {amount === null && <span className="error">Enter an amount with up to 6 decimals.</span>}
          <div className="box"><div><span className="muted">Available capital after change</span><span className="mono green">{amount === null ? '—' : usd(available(vault.balance, amount))}</span></div></div>
          {preview.length > 0 && (
            <div className="box">
              <div><span className="eyebrow">Effect on approved obligations</span></div>
              {preview.map((o) => (<div key={String(o.id)}><span>{o.name} <span className="mono muted">{usd(o.amount)}</span></span><Pill status={o.state} /></div>))}
            </div>
          )}
          {changed && amount > vault.balance && <div className="note warn">The reserve will be above your current balance. Nothing can execute until deposits cover the gap.</div>}
          <DeployNotice />
          <button type="submit" className="btn primary lg" disabled={!deployed || !changed}>Confirm in wallet</button>
        </form>
      )}
    </Modal>
  );
}

function CreateModal({ onClose }: { onClose: () => void }) {
  const { deployed, vault, go } = useDashboard();
  const { tx, run, reset } = useTx();
  const [form, setForm] = useState({ name: '', address: '', amount: '', priority: 'High' as Priority, repeat: '0', start: 'now', date: '' });
  const [review, setReview] = useState(false);
  const [touched, setTouched] = useState(false);
  const [approve, setApprove] = useState(true);
  const amount = parseUsd(form.amount);
  const address = form.address.trim();
  const interval = Number(form.repeat);
  const firstDueAt = form.start === 'date' && form.date ? Math.floor(new Date(form.date).getTime() / 1000) : 0;
  const errors = {
    name: !form.name.trim() ? 'Give the obligation a name.' : byteLength(form.name.trim()) > 31 ? 'Keep the name to 31 characters — it is stored on-chain.' : '',
    address: !isAddress(address) ? 'Enter a valid wallet address (0x…).'
      : [contracts.vault, contracts.usdc, '0x0000000000000000000000000000000000000000'].some((a) => a?.toLowerCase() === address.toLowerCase()) ? 'That address cannot receive a payment.' : '',
    amount: !amount ? 'Enter an amount above zero.' : '',
    date: form.start === 'date' && !(firstDueAt > Date.now() / 1000) ? 'Pick a date and time in the future.' : '',
  };
  const valid = !errors.name && !errors.address && !errors.amount && !errors.date;
  const submit = (e: FormEvent) => { e.preventDefault(); setTouched(true); if (valid) setReview(true); };
  const set = (key: keyof typeof form) => (value: string) => setForm((f) => ({ ...f, [key]: value }));
  const send = (andApprove: boolean) => {
    setApprove(andApprove);
    void run(() => vaultActions.create(form.name.trim(), getAddress(address), amount!, priorityValue[form.priority], interval, firstDueAt, andApprove));
  };

  return (
    <Modal title="Create obligation" onClose={onClose}>
      {tx.phase === 'confirmed' ? (
        <div className="state"><span className="done">✓</span><strong>{form.name.trim()} {approve ? 'created and approved' : 'saved'}</strong><span className="muted">{approve ? 'FLOW will pay it when it is due and your balance covers it above your reserve. You do not need to do anything else.' : 'It is awaiting your approval. Nothing will be paid until you approve it.'}</span>
          <button type="button" className="btn primary" onClick={() => { onClose(); go(`obligations/${vault.obligations.at(-1)?.id ?? ''}`); }}>{approve ? 'View it' : 'Review & approve'}</button></div>
      ) : tx.phase !== 'idle' ? (
        <TxProgress tx={tx} onClose={onClose} onRetry={reset} success="Created" />
      ) : !review ? (
        <form className="modal-body" onSubmit={submit} noValidate>
          <label className="field"><span>Obligation name</span><span className="input"><input value={form.name} onChange={(e) => set('name')(e.target.value)} placeholder="e.g. Supplier A" /></span>{touched && errors.name && <span className="error">{errors.name}</span>}</label>
          <label className="field"><span>Recipient wallet address</span><span className="input mono" style={{ fontSize: 13 }}><input value={form.address} onChange={(e) => set('address')(e.target.value)} placeholder="0x…" spellCheck={false} /></span>{touched && errors.address && <span className="error">{errors.address}</span>}</label>
          <label className="field"><span>Amount (USDC)</span><span className="input mono"><input value={form.amount} onChange={(e) => set('amount')(e.target.value)} inputMode="decimal" placeholder="0" /></span>{touched && errors.amount && <span className="error">{errors.amount}</span>}</label>
          <div className="field"><span>Priority</span><div className="row g8">{(['High', 'Medium', 'Low'] as const).map((p) => (<button key={p} type="button" className="chip grow" style={{ justifyContent: 'center' }} aria-pressed={form.priority === p} onClick={() => set('priority')(p)}>{p}</button>))}</div></div>
          <label className="field"><span>Repeats</span><span className="input"><select value={form.repeat} onChange={(e) => set('repeat')(e.target.value)}>{repeats.map((r) => <option key={r.seconds} value={r.seconds}>{r.label}</option>)}</select></span></label>
          <div className="field"><span>{interval ? 'First payment' : 'Pay'}</span><div className="row g8">
            <button type="button" className="chip grow" style={{ justifyContent: 'center' }} aria-pressed={form.start === 'now'} onClick={() => set('start')('now')}>As soon as possible</button>
            <button type="button" className="chip grow" style={{ justifyContent: 'center' }} aria-pressed={form.start === 'date'} onClick={() => set('start')('date')}>On a date</button>
          </div></div>
          {form.start === 'date' && <label className="field"><span>Date and time</span><span className="input mono"><input type="datetime-local" value={form.date} onChange={(e) => set('date')(e.target.value)} /></span>{touched && errors.date && <span className="error">{errors.date}</span>}</label>}
          <DeployNotice />
          <button type="submit" className="btn primary lg">Review</button>
        </form>
      ) : (
        <div className="modal-body">
          <div className="box">
            <div><span className="muted">Name</span><span>{form.name.trim()}</span></div>
            <div><span className="muted">Recipient</span><span className="mono" style={{ fontSize: 12.5 }}>{short(address)}</span></div>
            <div><span className="muted">Amount</span><span className="mono">{usd(amount!)}</span></div>
            <div><span className="muted">Priority</span><span>{form.priority}</span></div>
            <div><span className="muted">Repeats</span><span>{repeatLabel(interval)}</span></div>
            <div><span className="muted">{interval ? 'First payment' : 'Pay'}</span><span>{firstDueAt ? dateTime(firstDueAt) : 'As soon as funds allow'}</span></div>
          </div>
          <div className="note"><strong style={{ color: 'var(--text)', fontWeight: 400 }}>Approving authorises FLOW to pay without asking again{interval ? ', every period, until you cancel' : ''}.</strong> Every payment still has to respect your reserve, your balance and priority order.{interval ? ' A period that cannot be paid on time stays owed.' : ''}</div>
          {!deployed && <NotDeployed />}
          <button type="button" className="btn primary lg" disabled={!deployed} onClick={() => send(true)}>Create &amp; approve</button>
          <div className="row g10"><button type="button" className="btn ghost grow" onClick={() => setReview(false)}>Edit</button><button type="button" className="btn ghost grow" disabled={!deployed} onClick={() => send(false)}>Save without approving</button></div>
        </div>
      )}
    </Modal>
  );
}

function ConfirmModal({ modal, onClose }: { modal: Extract<ModalKind, { kind: 'pause' | 'approve' | 'cancel' }>; onClose: () => void }) {
  const { deployed, vault, obligations } = useDashboard();
  const { tx, run, reset } = useTx();
  // Capture the question once, so it does not flip when the chain state changes underneath it.
  const [copy] = useState(() => {
    if (modal.kind === 'pause') {
      const next = !vault.paused;
      return {
        title: next ? 'Pause automation?' : 'Resume automation?',
        body: next ? 'FLOW will stop evaluating and executing your obligations. Deposits, withdrawals and reserve changes stay available. Nothing already confirmed is reversed.' : 'FLOW will re-evaluate your approved obligations against your reserve and pay any that are due.',
        cta: next ? 'Pause automation' : 'Resume automation', done: next ? 'Automation paused' : 'Automation resumed', danger: next,
        send: () => vaultActions.setPaused(next),
      };
    }
    const o = obligations.find((x) => x.id === modal.id)!;
    const schedule = o.interval ? ` ${repeatLabel(o.interval).toLowerCase()}, until you cancel,` : '';
    return modal.kind === 'approve'
      ? { title: `Approve ${o.name}?`, body: `Authorises FLOW to pay ${usd(o.amount)} to ${short(o.recipient)}${schedule} when it is due. Recipient, amount and schedule are locked. Execution still depends on your reserve and priority rules.`, cta: 'Sign & approve', done: `${o.name} approved`, danger: false, send: () => vaultActions.approve(o.id) }
      : { title: `Cancel ${o.name}?`, body: `${o.interval ? 'No further payments will be made.' : 'The obligation will never be executed.'} This is recorded on-chain and cannot be undone — create a new obligation if you need it again.`, cta: 'Cancel obligation', done: `${o.name} cancelled`, danger: true, send: () => vaultActions.cancel(o.id) };
  });
  return (
    <Modal title={copy.title} onClose={onClose}>
      {tx.phase !== 'idle' ? (
        <TxProgress tx={tx} onClose={onClose} onRetry={reset} success={copy.done} />
      ) : (
        <div className="modal-body">
          <p className="muted" style={{ lineHeight: 1.6 }}>{copy.body}</p>
          <DeployNotice />
          <div className="row g10" style={{ justifyContent: 'flex-end' }}><button type="button" className="btn ghost" onClick={onClose}>Not now</button><button type="button" className={`btn ${copy.danger ? 'danger' : 'primary'}`} disabled={!deployed} onClick={() => run(copy.send)}>{copy.cta}</button></div>
        </div>
      )}
    </Modal>
  );
}

export function ModalHost({ modal, onClose }: { modal: ModalKind; onClose: () => void }) {
  switch (modal.kind) {
    case 'deposit': return <DepositModal onClose={onClose} />;
    case 'withdraw': return <WithdrawModal onClose={onClose} />;
    case 'reserve': return <ReserveModal onClose={onClose} />;
    case 'create': return <CreateModal onClose={onClose} />;
    default: return <ConfirmModal modal={modal} onClose={onClose} />;
  }
}
