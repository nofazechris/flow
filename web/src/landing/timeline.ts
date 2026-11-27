// Scroll timeline for the FLOW landing film: scene boundaries, camera path, easing curves and the
// illustrative settlement sequence. Pure data + math — no DOM, no three.js.
// Values are taken verbatim from the approved design (FLOW Landing / flow-film).

export const STARTS = [0, 0.075, 0.175, 0.26, 0.35, 0.43, 0.6, 0.67, 0.75, 0.85, 0.93] as const;
export const NAMES = [
  'Opening', 'The problem', 'Money enters FLOW', 'Intelligence', 'Protection', 'Execution',
  'Set it & forget it', 'Ecosystem', 'Product', 'Technology', 'Get started',
] as const;

export const clamp = (x: number, a = 0, b = 1) => (x < a ? a : x > b ? b : x);
export const ss = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};
export const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
export const loc = (p: number, a: number, b: number) => clamp((p - a) / (b - a));
export const win = (p: number, a: number, b: number, f = 0.012) => ss(a, a + f, p) * (1 - ss(b - f, b, p));
export const bump = (x: number, c: number, w: number) => Math.exp(-(((x - c) / w) ** 2));
export const fract = (x: number) => x - Math.floor(x);
export const fmt = (v: number) => '$' + Math.round(v).toLocaleString('en-US');

export type Keyframes = readonly (readonly [number, number])[];
export const kf = (K: Keyframes, p: number): number => {
  if (p <= K[0]![0]) return K[0]![1];
  for (let i = 1; i < K.length; i++) {
    if (p <= K[i]![0]) {
      const [a, va] = K[i - 1]!;
      const [b, vb] = K[i]!;
      return va + (vb - va) * ease(clamp((p - a) / (b - a)));
    }
  }
  return K[K.length - 1]![1];
};

/** Seeded PRNG so the "chaos" streams look identical on every load. */
export const rng = (seed: number) => {
  let s = seed;
  return () => ((s = (s * 16807) % 2147483647), (s - 1) / 2147483646);
};

export type Vec3 = readonly [number, number, number];
/** [progress, camera position, look-at target] */
export const CAM: readonly (readonly [number, Vec3, Vec3])[] = [
  [0.0, [0, 0.4, 34], [0, 0, 0]],
  [0.062, [-1.4, -0.2, 9.2], [-1.9, -0.7, 0]],
  [0.1, [-9, 2.2, 19], [-17, 0.5, 6]],
  [0.14, [-19, 0.8, 15], [-24, 0, 2]],
  [0.172, [-11, 1.2, 15], [0, 0, 0]],
  [0.212, [0.1, 0.15, 4.8], [-0.7, 0, 0]],
  [0.258, [-0.1, 0.05, 4.3], [-0.7, 0, 0]],
  [0.305, [1.2, 3.0, 11.6], [-2.9, 0.5, 0]],
  [0.348, [-0.9, 1.6, 11.4], [-3.1, 0.4, 0]],
  [0.385, [-3.6, -0.6, 5.2], [-3.3, -1.1, 0]],
  [0.428, [-4.2, -0.2, 5.8], [-3.5, -1.1, 0]],
  [0.47, [-1.0, 3.4, 14.6], [-2.5, 3.0, 0]],
  [0.595, [-3.0, 3.2, 15.2], [-2.5, 3.0, 0]],
  [0.665, [2.2, 1.5, 19.5], [0, -1.4, 0]],
  [0.735, [0, 3, 36], [0, -2.6, 0]],
  [0.79, [-3.1, 0.4, 9.6], [-3.1, 0, 0]],
  [0.848, [-3.1, 0.4, 9.6], [-3.1, 0, 0]],
  [0.885, [1.2, 0.6, 4.6], [-0.6, 0.2, 0]],
  [0.925, [-1.4, 0.9, 4.0], [-0.4, 0.3, -0.5]],
  [0.975, [0, 0.9, 12.5], [0, -1.7, 0]],
  [1.0, [0, 0.8, 12], [0, -1.7, 0]],
];

export const GLOW: Keyframes = [[0, 0.35], [0.06, 1], [0.09, 0.55], [0.16, 0.55], [0.2, 1], [0.75, 1], [0.79, 0.5], [0.85, 0.5], [0.88, 0.75], [0.93, 0.75], [0.96, 1], [1, 1]];
export const EX: Keyframes = [[0, 0], [0.262, 0], [0.31, 1], [0.6, 1], [0.67, 0.45], [0.75, 0.45], [0.8, 0.25], [0.86, 0.25], [0.9, 0.75], [0.93, 0.75], [0.98, 0.12], [1, 0.12]];
export const SH: Keyframes = [[0, 0], [0.352, 0], [0.372, 1], [0.43, 1], [0.45, 0.3], [0.6, 0.3], [0.63, 0], [0.87, 0], [0.9, 0.5], [0.92, 0], [1, 0]];
export const EXP: Keyframes = [[0, 1], [0.19, 1], [0.212, 0.78], [0.258, 0.78], [0.285, 1], [0.75, 1], [0.78, 0.68], [0.845, 0.68], [0.87, 0.72], [0.925, 0.72], [0.95, 1], [1, 1]];

/** Moments in the film that carry a pulse / sound cue. */
export const EV = { d1: 0.1952, d2: 0.2249, blk: 0.39, aPaid: 0.4708, bBlk: 0.4912, dep2: 0.5225, bPaid: 0.549 } as const;

export type PayStatus = 'Approved' | 'Settling' | 'Paid' | 'Evaluating' | 'Pending' | 'Queued';

/**
 * The illustrative $100 → +$450 → +$200 sequence played in scene 06.
 * `s` is scene-local progress (0–1). Mirrors the rules enforced by FlowVault on-chain:
 * available = balance − reserve; no partial payments; deferred obligations wait for funds.
 */
export function execState(s: number): { bal: number; A: PayStatus; B: PayStatus; C: PayStatus } {
  let bal = 550;
  if (s >= 0.24) bal = 550 - 250 * ss(0.24, 0.28, s);
  if (s >= 0.28) bal = 300 + 200 * ss(0.54, 0.58, s);
  if (s >= 0.58) bal = 500 - 180 * ss(0.7, 0.74, s);
  const A: PayStatus = s < 0.12 ? 'Approved' : s < 0.24 ? 'Settling' : 'Paid';
  const B: PayStatus = s < 0.29 ? 'Approved' : s < 0.36 ? 'Evaluating' : s < 0.6 ? 'Pending' : s < 0.7 ? 'Settling' : 'Paid';
  const C: PayStatus = s < 0.84 ? 'Approved' : 'Queued';
  return { bal, A, B, C };
}

/** [text colour, border colour, border style] */
export const STATUS_STYLE: Record<PayStatus, readonly [string, string, string]> = {
  Paid: ['#27D98A', 'rgba(39,217,138,.55)', 'solid'],
  Settling: ['#F4F7F4', 'rgba(244,247,244,.6)', 'solid'],
  Pending: ['#929C95', 'rgba(146,156,149,.6)', 'dashed'],
  Queued: ['#929C95', 'rgba(146,156,149,.6)', 'dashed'],
  Evaluating: ['#F4F7F4', 'rgba(244,247,244,.35)', 'dashed'],
  Approved: ['#929C95', 'rgba(244,247,244,.2)', 'solid'],
};

/** Shared mutable film state (read by both the DOM controller and the 3D scene). */
export interface FilmState {
  target: number;
  cur: number;
  cam: number;
  reduced: boolean;
  mobile: boolean;
  lite: boolean;
  t0: number;
  last: number;
  dead: boolean;
  mx: number;
  my: number;
  smx: number;
  smy: number;
  acc: number;
  prev: number;
  menu: boolean;
  lock: boolean;
  force: boolean;
  err?: string;
  errLogged?: boolean;
}
