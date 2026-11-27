// Scroll-driven controller for the FLOW landing film.
// Reads scroll progress, drives scene overlays / bindings / UI chrome, and feeds the 3D scene.
// The markup itself lives in Scenes.tsx; this module only reads data-* attributes from it.
import { load3D, type LabelRef, type Scene3D } from './scene3d';
import {
  EV, NAMES, STARTS, STATUS_STYLE, clamp, execState, fmt, loc, ss,
  type FilmState, type PayStatus,
} from './timeline';

export interface FilmOptions {
  bloom: number;
  autoplay: boolean;
}

export interface FilmHandle {
  setOpts(o: Partial<FilmOptions>): void;
  goto(v: number): void;
  dispose(): void;
}

interface Overlay {
  el: HTMLElement;
  t0: number;
  t1: number;
  intro: boolean;
  lines: { el: HTMLElement; mask: boolean; last?: number }[];
  vis: boolean | null;
}

const SOUNDS: readonly (readonly [number, number])[] = [
  [EV.d1, 440], [EV.d2, 440], [EV.blk, 196], [EV.aPaid, 660], [EV.bBlk, 220], [EV.dep2, 440], [EV.bPaid, 660],
];
const F = 0.012;

export function mountFilm(root: HTMLElement, opts: Partial<FilmOptions> = {}): FilmHandle {
  const o: FilmOptions = { bloom: 0.9, autoplay: false, ...opts };
  const $ = <T extends HTMLElement = HTMLElement>(s: string) => root.querySelector<T>(s);
  const $$ = <T extends HTMLElement = HTMLElement>(s: string) => [...root.querySelectorAll<T>(s)];
  const track = $('[data-track]')!;
  const reducedMq = matchMedia('(prefers-reduced-motion: reduce)');
  const st: FilmState = {
    target: 0, cur: 0, cam: 0, reduced: reducedMq.matches, mobile: false, lite: false,
    t0: performance.now(), last: performance.now(), dead: false,
    mx: 0, my: 0, smx: 0, smy: 0, acc: 0, prev: 0, menu: false, lock: false, force: false,
  };
  let three: Scene3D | null = null;

  const maxScroll = () => Math.max(1, track.offsetHeight - innerHeight);
  const read = () => { if (!st.lock) st.target = clamp(scrollY / maxScroll()); };

  const debug = import.meta.env.DEV || /[?&]debug\b/.test(location.search);
  if (debug) {
    const w = window as unknown as Record<string, unknown>;
    w.__flowState = st;
    // Deterministically render the film at progress v (used by visual checks).
    w.__flowSeek = (v: number) => {
      st.lock = true;
      st.target = st.cur = st.cam = v;
      st.last = performance.now() - 16;
      st.force = true;
      step(performance.now());
      st.force = false;
    };
  }
  read();
  st.cur = st.cam = st.prev = st.target;
  if (st.target > 0.02) st.t0 -= 20000; // reloaded mid-page: skip the intro

  // ---------- DOM indexes ----------
  const overlays: Overlay[] = $$('[data-t0]').map((el) => ({
    el, t0: +el.dataset.t0!, t1: +el.dataset.t1!, intro: el.hasAttribute('data-intro'), vis: null,
    lines: [...el.querySelectorAll<HTMLElement>('[data-line]')].map((l) => ({ el: l, mask: l.dataset.line === 'mask' })),
  }));
  const binds: Record<string, HTMLElement> = {};
  $$('[data-bind]').forEach((el) => { binds[el.dataset.bind!] = el; });
  const cache: Record<string, string> = {};
  const setText = (k: string, v: string) => { const b = binds[k]; if (b && cache[k] !== v) { b.textContent = v; cache[k] = v; } };
  const ledger = $$('[data-s]').map((el) => ({ el, s: +el.dataset.s!, on: null as boolean | null }));
  const statusEls: Record<string, HTMLElement & { _v?: string }> = {};
  $$('[data-status]').forEach((el) => { statusEls[el.dataset.status!] = el; });
  const stageCards = $$('[data-stage-card]');
  const railFill = $('[data-rail-fill]');
  const ticks = $$('[data-tick]');
  const nav = $('[data-nav]');
  const loader = $('[data-loader]');
  const ticker = $('[data-ticker]');
  const labels: LabelRef[] = $$('[data-anchor]').map((el) => ({ el, name: el.dataset.anchor!, a0: +el.dataset.a0!, a1: +el.dataset.a1!, vis: null }));
  const hideM = $$('[data-hide-mobile]');
  const showM = $$('[data-show-mobile]');
  const hideS = $$('[data-hide-short]');
  const menuPanel = $('[data-menu-panel]');
  // Remember authored display values once (idempotent across remounts).
  hideM.forEach((e) => { e.dataset.d ??= e.style.display || ''; });
  hideS.forEach((e) => { e.dataset.d ??= e.style.display || ''; });
  showM.forEach((e) => { e.dataset.d ??= e.style.display && e.style.display !== 'none' ? e.style.display : 'flex'; });
  const canZoom = typeof CSS !== 'undefined' && CSS.supports('zoom', '1');

  let lastW = 0;
  function applyLayout() {
    st.mobile = innerWidth < 760;
    hideM.forEach((e) => { e.style.display = st.mobile ? 'none' : e.dataset.d!; });
    showM.forEach((e) => { e.style.display = st.mobile ? e.dataset.d! : 'none'; });
    if (!st.mobile && menuPanel) { menuPanel.style.display = 'none'; st.menu = false; }
    const short = innerHeight < 720;
    hideS.forEach((e) => { e.style.display = short || (st.mobile && e.hasAttribute('data-hide-mobile')) ? 'none' : e.dataset.d!; });
    // Scale tall panels so they always fit the viewport.
    $$('[data-fit]').forEach((e) => {
      if (canZoom) e.style.zoom = '1'; else e.style.transform = 'none';
      const h = e.offsetHeight;
      if (!h) return;
      const k = Math.min(1, (innerHeight - +e.dataset.fit!) / h);
      if (canZoom) e.style.zoom = k.toFixed(3);
      else { e.style.transformOrigin = 'left bottom'; e.style.transform = `scale(${k.toFixed(3)})`; }
    });
  }
  applyLayout();
  const layoutTimer = setTimeout(applyLayout, 1200);
  document.fonts?.ready.then(applyLayout);

  // ---------- ambient sound (procedural, off by default) ----------
  const snd: { on: boolean; ctx: AudioContext | null; master: GainNode | null } = { on: false, ctx: null, master: null };
  function soundToggle() {
    try {
      if (!snd.ctx) {
        const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        const C = new AC();
        snd.ctx = C;
        const m = C.createGain(); m.gain.value = 0; m.connect(C.destination); snd.master = m;
        const lp = C.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 380; lp.Q.value = 0.6; lp.connect(m);
        ([[55, 'sine', 0.5], [82.4, 'sine', 0.3], [110.3, 'triangle', 0.08], [164.8, 'sine', 0.05]] as const).forEach(([f, t, g]) => {
          const os = C.createOscillator(); os.type = t; os.frequency.value = f;
          const gg = C.createGain(); gg.gain.value = g; os.connect(gg); gg.connect(lp); os.start();
        });
        const lfo = C.createOscillator(); lfo.frequency.value = 0.07;
        const lg = C.createGain(); lg.gain.value = 160; lfo.connect(lg); lg.connect(lp.frequency); lfo.start();
        const nb = C.createBuffer(1, C.sampleRate * 2, C.sampleRate);
        const d = nb.getChannelData(0);
        for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
        const ns = C.createBufferSource(); ns.buffer = nb; ns.loop = true;
        const bp = C.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 900; bp.Q.value = 0.7;
        const ng = C.createGain(); ng.gain.value = 0.02; ns.connect(bp); bp.connect(ng); ng.connect(m); ns.start();
      }
      snd.on = !snd.on;
      void snd.ctx.resume();
      snd.master!.gain.setTargetAtTime(snd.on ? 0.14 : 0, snd.ctx.currentTime, 0.5);
      setText('soundLabel', snd.on ? 'Sound on' : 'Sound off');
      $$('[data-sound-bar]').forEach((b) => { b.style.animationPlayState = snd.on ? 'running' : 'paused'; });
      $('[data-sound]')?.setAttribute('aria-pressed', snd.on ? 'true' : 'false');
    } catch (e) { console.warn(e); }
  }
  function ping(f = 660, v = 0.05) {
    if (!snd.on || !snd.ctx) return;
    const C = snd.ctx, t = C.currentTime;
    ([[f, v], [f * 1.5, v * 0.35]] as const).forEach(([fr, g]) => {
      const os = C.createOscillator(); os.type = 'sine'; os.frequency.value = fr;
      const gg = C.createGain();
      gg.gain.setValueAtTime(0, t); gg.gain.linearRampToValueAtTime(g, t + 0.02); gg.gain.exponentialRampToValueAtTime(0.0001, t + 1.6);
      os.connect(gg); gg.connect(C.destination); os.start(t); os.stop(t + 1.7);
    });
  }

  // ---------- events ----------
  const goto = (v: number) => { scrollTo(0, Math.round(v * maxScroll()) + 1); };
  const closeMenu = () => { if (menuPanel) menuPanel.style.display = 'none'; st.menu = false; };
  const onScroll = () => read();
  const onResize = () => {
    // Mobile browsers fire resize on every URL-bar show/hide (height only). Re-layout the 3D
    // buffers only when the width changes or the height changes by a real amount.
    const w = innerWidth;
    const widthChanged = w !== lastW;
    lastW = w;
    applyLayout();
    read();
    if (widthChanged || !st.mobile) three?.resize();
  };
  lastW = innerWidth;
  const onMove = (e: PointerEvent) => { st.mx = (e.clientX / innerWidth) * 2 - 1; st.my = (e.clientY / innerHeight) * 2 - 1; };
  const onClick = (e: Event) => {
    const t = e.target as HTMLElement;
    const g = t.closest<HTMLElement>('[data-goto]');
    if (g) { e.preventDefault(); goto(+g.dataset.goto!); closeMenu(); return; }
    if (t.closest('[data-sound]')) { soundToggle(); return; }
    if (t.closest('[data-menu]')) { st.menu = !st.menu; if (menuPanel) menuPanel.style.display = st.menu ? 'flex' : 'none'; }
  };
  const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && st.menu) closeMenu(); };
  const onReduced = () => { st.reduced = reducedMq.matches; };
  addEventListener('scroll', onScroll, { passive: true });
  addEventListener('resize', onResize);
  addEventListener('pointermove', onMove, { passive: true });
  addEventListener('keydown', onKey);
  reducedMq.addEventListener('change', onReduced);
  root.addEventListener('click', onClick);

  // ---------- overlays: scene fade + masked-line reveals ----------
  function updOverlays(p: number, el: number) {
    for (const ov of overlays) {
      const a = (ov.t0 < 0 ? 1 : ss(ov.t0, ov.t0 + F, p)) * (1 - ss(ov.t1 - F, ov.t1, p));
      const vis = a > 0.001;
      if (vis !== ov.vis) {
        ov.el.style.visibility = vis ? 'visible' : 'hidden';
        ov.el.style.pointerEvents = vis ? '' : 'none';
        ov.vis = vis;
      }
      if (!vis) continue;
      ov.el.style.opacity = a.toFixed(3);
      const drive = ov.intro ? clamp((el - 0.9) / 2.6) : ss(ov.t0, ov.t0 + F * 2.6, p);
      const n = ov.lines.length;
      const sg = Math.min(0.16, 0.6 / Math.max(1, n));
      ov.lines.forEach((l, i) => {
        const lv = clamp((drive - i * sg) / Math.max(0.2, 1 - (n - 1) * sg));
        const e = 1 - Math.pow(1 - lv, 3);
        if (l.last === e) return;
        l.last = e;
        l.el.style.transform = l.mask ? `translate3d(0,${((1 - e) * 112).toFixed(2)}%,0)` : `translate3d(0,${((1 - e) * 22).toFixed(1)}px,0)`;
        l.el.style.opacity = l.mask ? (e > 0 ? '1' : '0') : e.toFixed(3);
      });
    }
  }

  const tickerItems: string[] = ticker ? (JSON.parse(ticker.dataset.items || '[]') as string[]) : [];
  function updUI(p: number, el: number) {
    let si = 0;
    for (let i = 0; i < STARTS.length; i++) if (p >= STARTS[i]! - 0.0005) si = i;
    setText('sceneNum', String(si + 1).padStart(2, '0'));
    setText('sceneName', NAMES[si]!);
    setText('pct', Math.round(p * 100) + '%');
    if (railFill) railFill.style.height = (p * 100).toFixed(2) + '%';
    ticks.forEach((t: HTMLElement & { _on?: boolean }, i) => {
      const on = i <= si;
      if (t._on !== on) {
        t._on = on;
        const d = t.firstElementChild as HTMLElement | null;
        if (d) { d.style.background = on ? '#27D98A' : '#050706'; d.style.borderColor = on ? '#27D98A' : 'rgba(244,247,244,.35)'; }
      }
    });
    if (nav) {
      const a = clamp(p * 12) * 0.72;
      nav.style.background = `rgba(5,7,6,${a.toFixed(3)})`;
      nav.style.borderBottomColor = `rgba(244,247,244,${(a * 0.1).toFixed(3)})`;
    }
    // scene 03 — illustrative deposit counter
    const s3 = loc(p, 0.175, 0.26);
    const b3 = s3 < 0.24 ? 0 : s3 < 0.58 ? 100 * ss(0.24, 0.29, s3) : 100 + 450 * ss(0.59, 0.65, s3);
    setText('bal3', fmt(b3));
    setText('dep3', s3 < 0.24 ? 'Awaiting deposit' : s3 < 0.59 ? 'Deposit received · +$100' : 'Deposit received · +$450');
    // scene 05 — reserve boundary
    const s5 = loc(p, 0.35, 0.43);
    setText('shieldStatus', s5 < 0.5 ? 'Boundary armed' : 'Payment attempt stopped at boundary');
    // scene 06 — settlement ledger
    const s6 = loc(p, 0.43, 0.6);
    const ex = execState(s6);
    setText('bal6', fmt(ex.bal));
    ledger.forEach((r) => {
      const on = s6 >= r.s;
      if (r.on !== on) { r.on = on; r.el.style.opacity = on ? '1' : '.18'; }
    });
    (['A', 'B', 'C'] as const).forEach((k) => {
      const e = statusEls[k];
      if (!e) return;
      const v: PayStatus = ex[k];
      if (e._v === v) return;
      e._v = v;
      e.textContent = v;
      const [c, b, bs] = STATUS_STYLE[v];
      e.style.color = c; e.style.borderColor = b; e.style.borderStyle = bs;
    });
    // scene 07 — rotating activity ticker
    if (ticker && tickerItems.length) {
      const i = Math.floor(el / 1.5) % tickerItems.length;
      const t = ticker as HTMLElement & { _i?: number };
      if (t._i !== i) { t._i = i; ticker.textContent = tickerItems[i] ?? ''; }
    }
    // scene 10 — observe / evaluate / execute
    const s10 = loc(p, 0.85, 0.93);
    const ai = s10 < 0.34 ? 0 : s10 < 0.67 ? 1 : 2;
    stageCards.forEach((c: HTMLElement & { _on?: boolean }, i) => {
      const on = i === ai;
      if (c._on === on) return;
      c._on = on;
      c.style.borderColor = on ? 'rgba(39,217,138,.6)' : '#1F2722';
      c.style.background = on ? 'rgba(23,63,46,.35)' : 'rgba(10,14,12,.7)';
      const n = c.querySelector<HTMLElement>('[data-stage-num]');
      if (n) n.style.color = on ? '#27D98A' : '#929C95';
    });
    for (const [ep, f] of SOUNDS) if (st.prev < ep && p >= ep) ping(f);
    st.prev = p;
  }

  // ---------- main loop ----------
  let raf = 0;
  function frame(now: number) {
    if (st.dead) return;
    raf = requestAnimationFrame(frame);
    step(now);
  }
  function step(now: number) {
    const dt = Math.min(0.05, (now - st.last) / 1000);
    st.last = now;
    if (o.autoplay) {
      st.acc += (maxScroll() / 85) * dt; // ~85 s end-to-end — handy for recording the demo
      if (st.acc >= 1) { const n = Math.floor(st.acc); st.acc -= n; if (scrollY < maxScroll() - 1) scrollBy(0, n); }
    }
    st.cur += (st.target - st.cur) * (st.reduced ? 1 : 1 - Math.exp(-dt * 3.2));
    if (Math.abs(st.target - st.cur) < 1e-5) st.cur = st.target;
    if (st.reduced) {
      // Reduced motion: the camera rests at the centre of the current scene instead of travelling.
      let si = 0;
      for (let i = 0; i < STARTS.length; i++) if (st.target >= STARTS[i]!) si = i;
      const end = STARTS[si + 1] ?? 1;
      const ct = (STARTS[si]! + end) / 2;
      st.cam += (ct - st.cam) * (1 - Math.exp(-dt * 2.4));
    } else st.cam = st.cur;
    const p = st.cur;
    const el = (now - st.t0) / 1000;
    st.smx += (st.mx - st.smx) * (1 - Math.exp(-dt * 2));
    st.smy += (st.my - st.smy) * (1 - Math.exp(-dt * 2));
    try {
      updOverlays(p, el);
      updUI(p, el);
      if (three && (!document.hidden || st.force)) three.render(p, st.cam, el, dt);
    } catch (err) {
      st.err = String((err as Error)?.stack || err);
      if (!st.errLogged) { st.errLogged = true; console.error('FLOW frame error: ' + st.err); }
    }
  }
  raf = requestAnimationFrame(frame);

  load3D($('[data-canvas]')!, st, o.bloom, labels)
    .then((t) => {
      if (st.dead) { t.dispose(); return; }
      three = t;
      if (loader) { loader.style.opacity = '0'; setTimeout(() => { loader.style.display = 'none'; }, 1400); }
    })
    .catch((e) => {
      console.warn('FLOW 3D unavailable, static fallback shown.', e);
      const fb = $('[data-fallback]');
      if (fb) fb.style.display = 'flex';
      if (loader) loader.style.display = 'none';
    });

  return {
    setOpts(n) { Object.assign(o, n); three?.setBloom(o.bloom); },
    goto,
    dispose() {
      st.dead = true;
      cancelAnimationFrame(raf);
      clearTimeout(layoutTimer);
      removeEventListener('scroll', onScroll);
      removeEventListener('resize', onResize);
      removeEventListener('pointermove', onMove);
      removeEventListener('keydown', onKey);
      reducedMq.removeEventListener('change', onReduced);
      root.removeEventListener('click', onClick);
      three?.dispose();
      void snd.ctx?.close();
    },
  };
}
