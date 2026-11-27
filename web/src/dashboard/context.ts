import { createContext, useContext } from 'react';
import type { Address } from 'viem';
import type { ReactiveState } from './data';
import type { Activity, Obligation, VaultSnapshot } from './model';

export type ModalKind =
  | { kind: 'deposit' } | { kind: 'withdraw' } | { kind: 'reserve' } | { kind: 'create' }
  | { kind: 'pause' } | { kind: 'approve'; id: bigint } | { kind: 'cancel'; id: bigint };

export interface Dashboard {
  /** False while no vault contract is configured: every figure is zero and nothing can be sent. */
  deployed: boolean;
  vault: VaultSnapshot;
  obligations: Obligation[];
  activity: Activity[];
  activityError: boolean;
  reactive: ReactiveState | undefined;
  account: Address;
  walletUsdc: bigint | undefined;
  go: (path: string) => void;
  open: (modal: ModalKind) => void;
  showTx: (activity: Activity) => void;
  disconnect: () => void;
}

export const DashboardContext = createContext<Dashboard | null>(null);

export function useDashboard(): Dashboard {
  const value = useContext(DashboardContext);
  if (!value) throw new Error('useDashboard used outside the dashboard');
  return value;
}
