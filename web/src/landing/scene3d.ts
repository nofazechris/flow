// The 3D half of the landing film: renderer, post-processing, particle streams, the FLOW Engine and
// camera rig. `render(p, cam, elapsed, dt)` is driven by the scroll controller in film.ts.
import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { createFlowEngine, type DestNode } from '../engine/flowEngine';
import {
  CAM, EV, EX, EXP, GLOW, SH, bump, clamp, ease, execState, fract, kf, loc, rng, ss, win,
  type FilmState, type Vec3,
} from './timeline';

export interface LabelRef {
  el: HTMLElement;
  name: string;
  a0: number;
  a1: number;
  vis: boolean | null;
  minY?: number;
}

export interface Scene3D {
  render(p: number, pc: number, el: number, dt: number): void;
  resize(): void;
  setBloom(v: number): void;
  dispose(): void;
}

const GREEN = 0x27d98a;
const WHITE = 0xf4f7f4;
const GREY = 0x929c95;

const ptVS = `attribute float aSize;attribute float aAlpha;varying float vA;uniform float uSize;uniform float uPR;
void main(){vec4 mv=modelViewMatrix*vec4(position,1.0);gl_Position=projectionMatrix*mv;gl_PointSize=min(56.0,aSize*uSize*uPR*(60.0/max(0.1,-mv.z)));vA=aAlpha;}`;
const ptFS = `uniform vec3 uColor;uniform float uOpacity;varying float vA;
void main(){vec2 c=gl_PointCoord-0.5;float d=length(c);
// GLSL leaves smoothstep(e0,e1,x) undefined when e0>=e1 (some GPUs return NaN, which bloom then smears into
// flickering black squares), so the falloffs are written with ascending edges.
float a=1.0-smoothstep(0.0,0.5,d);a*=a;gl_FragColor=vec4(uColor*(1.0+2.2*(1.0-smoothstep(0.0,0.16,d))),a*vA*uOpacity);}`;

interface Packet { tail: number; head: number; op: number }

export async function load3D(host: HTMLElement, st: FilmState, bloomStrength: number, labels: LabelRef[]): Promise<Scene3D> {
  const T = THREE;
  const mobile = innerWidth < 760;
  const nav = navigator as Navigator & { deviceMemory?: number };
  const LITE = (st.lite = mobile || (navigator.hardwareConcurrency || 8) <= 4 || (nav.deviceMemory || 8) <= 4 || /[?&]lite\b/.test(location.search));
  const DENS = LITE ? 0.4 : 1;
  const PR = Math.min(devicePixelRatio || 1, LITE ? 1.25 : 1.75);

  const renderer = new T.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
  renderer.setPixelRatio(PR);
  renderer.setSize(innerWidth, innerHeight);
  renderer.toneMapping = T.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1;
  renderer.setClearColor(0x050706, 1);
  renderer.domElement.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block';
  host.appendChild(renderer.domElement);

  const scene = new T.Scene();
  scene.fog = new T.FogExp2(0x050706, 0.016);
  const pmrem = new T.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  const camera = new T.PerspectiveCamera(mobile ? 52 : 40, innerWidth / innerHeight, 0.05, 400);

  scene.add(new T.HemisphereLight(0x1c2e25, 0x050706, 0.5));
  const key = new T.DirectionalLight(0xe4ece7, 1.1);
  key.position.set(5, 8, 6);
  scene.add(key);
  const rim = new T.DirectionalLight(0x27d98a, 1.6);
  rim.position.set(-6, -2, -6);
  scene.add(rim);
  const rim2 = new T.DirectionalLight(0x087f54, 1.2);
  rim2.position.set(6, 3, -5);
  scene.add(rim2);

  const rt = new T.WebGLRenderTarget(innerWidth * PR, innerHeight * PR, { type: T.HalfFloatType, samples: LITE ? 0 : 4 });
  const composer = new EffectComposer(renderer, rt);
  composer.setPixelRatio(PR);
  composer.setSize(innerWidth, innerHeight);
  composer.addPass(new RenderPass(scene, camera));
  const bloom = new UnrealBloomPass(new T.Vector2(innerWidth / (LITE ? 4 : 2), innerHeight / (LITE ? 4 : 2)), bloomStrength, 0.62, 0.86);
  composer.addPass(bloom);
  composer.addPass(new OutputPass());

  // ---------- particle streams ----------
  interface StreamOpts { count?: number; color?: number; size?: number; spread?: number; speed?: number; taper?: number; closed?: boolean; boost?: number; parent?: THREE.Object3D }
  const streams: Stream[] = [];
  class Stream {
    count: number;
    N = 220;
    tb: Float32Array;
    ph: Float32Array;
    sp: Float32Array;
    off: Float32Array;
    pos: Float32Array;
    al: Float32Array;
    obj: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>;
    tail = 0;
    head = 1;
    op = 0;
    speed: number;
    taper: number;
    closed: boolean;
    constructor(pts: readonly Vec3[], { count = 200, color = GREEN, size = 1, spread = 0.1, speed = 0.12, taper = 0, closed = false, boost = 1.6, parent = scene }: StreamOpts = {}) {
      this.count = count = Math.max(8, Math.round(count * DENS));
      const curve = new T.CatmullRomCurve3(pts.map((a) => new T.Vector3(...a)), closed, 'centripetal');
      const N = this.N;
      const tb = curve.getSpacedPoints(N);
      this.tb = new Float32Array((N + 1) * 3);
      tb.forEach((v, i) => { this.tb[i * 3] = v.x; this.tb[i * 3 + 1] = v.y; this.tb[i * 3 + 2] = v.z; });
      this.ph = new Float32Array(count);
      this.sp = new Float32Array(count);
      this.off = new Float32Array(count * 3);
      const sizes = new Float32Array(count);
      for (let i = 0; i < count; i++) {
        this.ph[i] = Math.random();
        this.sp[i] = 0.7 + Math.random() * 0.6;
        sizes[i] = 0.45 + Math.random() * 1.2;
        const r = spread * Math.pow(Math.random(), 0.7);
        const th = Math.random() * 6.283;
        const ph = Math.acos(2 * Math.random() - 1);
        this.off[i * 3] = r * Math.sin(ph) * Math.cos(th);
        this.off[i * 3 + 1] = r * Math.sin(ph) * Math.sin(th);
        this.off[i * 3 + 2] = r * Math.cos(ph);
      }
      const g = new T.BufferGeometry();
      this.pos = new Float32Array(count * 3);
      this.al = new Float32Array(count);
      g.setAttribute('position', new T.BufferAttribute(this.pos, 3));
      g.setAttribute('aSize', new T.BufferAttribute(sizes, 1));
      g.setAttribute('aAlpha', new T.BufferAttribute(this.al, 1));
      const mat = new T.ShaderMaterial({
        uniforms: { uColor: { value: new T.Color(color).multiplyScalar(boost) }, uOpacity: { value: 0 }, uSize: { value: size }, uPR: { value: PR } },
        vertexShader: ptVS, fragmentShader: ptFS, transparent: true, depthWrite: false, blending: T.AdditiveBlending,
      });
      this.obj = new T.Points(g, mat);
      this.obj.frustumCulled = false;
      parent.add(this.obj);
      this.speed = speed;
      this.taper = taper;
      this.closed = closed;
      streams.push(this);
    }
    set(tail: number, head: number, op: number) {
      this.tail = clamp(tail);
      this.head = clamp(head);
      this.op = op;
      return this;
    }
    end() {
      const n = this.N * 3;
      return new T.Vector3(this.tb[n], this.tb[n + 1], this.tb[n + 2]);
    }
    update(t: number) {
      const vis = this.op > 0.003 && this.head > this.tail + 0.001;
      this.obj.visible = vis;
      if (!vis) return;
      this.obj.material.uniforms.uOpacity!.value = this.op;
      const P = this.pos, A = this.al, tb = this.tb, N = this.N;
      const span = this.head - this.tail;
      const sp = st.reduced ? 0.3 : 1;
      for (let i = 0; i < this.count; i++) {
        const f = fract(this.ph[i]! + t * this.speed * this.sp[i]! * sp);
        const u = this.tail + f * span;
        const x = u * N;
        const i0 = Math.min(N - 1, x | 0);
        const fr = x - i0;
        const j = i0 * 3;
        const k = j + 3;
        const tp = 1 - this.taper * u;
        const q = i * 3;
        P[q] = tb[j]! + (tb[k]! - tb[j]!) * fr + this.off[q]! * tp;
        P[q + 1] = tb[j + 1]! + (tb[k + 1]! - tb[j + 1]!) * fr + this.off[q + 1]! * tp;
        P[q + 2] = tb[j + 2]! + (tb[k + 2]! - tb[j + 2]!) * fr + this.off[q + 2]! * tp;
        A[i] = this.closed ? 1 : ss(0, 0.07, f) * (1 - ss(0.86, 1, f));
      }
      this.obj.geometry.attributes.position!.needsUpdate = true;
      this.obj.geometry.attributes.aAlpha!.needsUpdate = true;
    }
  }
  const packet = (s: number, a: number, b: number, len = 0.45): Packet | null => {
    const h = (s - a) / (b - a);
    if (h <= 0 || h >= 1.4) return null;
    return { tail: h * 1.4 - len, head: h * 1.4, op: ss(0, 0.05, h) * (1 - ss(1.25, 1.4, h)) };
  };
  const OFF: Packet = { tail: 0, head: 0, op: 0 };

  // ---------- dust ----------
  const dustMat = (() => {
    const n = Math.round(2200 * DENS);
    const pos = new Float32Array(n * 3), sz = new Float32Array(n), al = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      pos[i * 3] = (Math.random() - 0.5) * 90;
      pos[i * 3 + 1] = (Math.random() - 0.5) * 40;
      pos[i * 3 + 2] = -40 + Math.random() * 110;
      sz[i] = 0.3 + Math.random() * 0.8;
      al[i] = 0.25 + Math.random() * 0.6;
    }
    const g = new T.BufferGeometry();
    g.setAttribute('position', new T.BufferAttribute(pos, 3));
    g.setAttribute('aSize', new T.BufferAttribute(sz, 1));
    g.setAttribute('aAlpha', new T.BufferAttribute(al, 1));
    const m = new T.ShaderMaterial({
      uniforms: { uColor: { value: new T.Color(0x9fb2a6) }, uOpacity: { value: 0.55 }, uSize: { value: 0.7 }, uPR: { value: PR }, uTime: { value: 0 } },
      vertexShader: ptVS.replace('void main(){vec4 mv=modelViewMatrix*vec4(position,1.0);', 'uniform float uTime;void main(){vec3 p=position;p.y+=sin(uTime*.12+position.x*.3)*.5;p.x+=cos(uTime*.09+position.z*.2)*.5;vec4 mv=modelViewMatrix*vec4(p,1.0);'),
      fragmentShader: ptFS, transparent: true, depthWrite: false, blending: T.AdditiveBlending,
    });
    const d = new T.Points(g, m);
    d.frustumCulled = false;
    scene.add(d);
    return m;
  })();

  // ---------- FLOW Engine (shared brand asset) ----------
  const engine = createFlowEngine({ lite: LITE });
  const root = engine.root;
  scene.add(root);
  const { coreG, AV } = engine;
  new Stream([[0.36, 0, 0], [0, 0.36, 0], [-0.36, 0, 0], [0, -0.36, 0]], { count: 80, size: 0.35, spread: 0.05, speed: 0.16, closed: true, parent: coreG, boost: 1.8 }).set(0, 1, 1);
  new Stream([[0, 0.34, 0.1], [0, 0, 0.38], [0, -0.34, -0.1], [0, 0, -0.38]], { count: 60, size: 0.3, spread: 0.05, speed: -0.13, closed: true, parent: coreG, boost: 1.4 }).set(0, 1, 0.8);
  const availFlow = new Stream(AV.flowPts!, { count: 260, size: 0.55, spread: 0.16, speed: 0.22, parent: AV.g, boost: 1.7 });

  // ---------- destinations ----------
  const makeNode = (pos: Vec3): DestNode => engine.makeNode([pos[0], pos[1], pos[2]]);
  const setNode = engine.setNode;
  const DEST: Record<'A' | 'B' | 'C', Vec3> = { A: [-3.4, 4.9, 0.3], B: [0, 5.7, 0.3], C: [3.4, 4.9, 0.3] };
  const dests = { A: makeNode(DEST.A), B: makeNode(DEST.B), C: makeNode(DEST.C) };
  const payStream = (from: Vec3, to: Vec3, mx: number) =>
    new Stream([from, [from[0] + mx * 0.5, from[1] + 0.9, 0.15], [to[0] * 0.78, to[1] - 0.35, 0.3], to], { count: 240, spread: 0.09, speed: 0.5, parent: root, boost: 1.9 });
  const pay = { A: payStream([-0.76, 2.73, 0], DEST.A, -1), B: payStream([0, 2.88, 0], DEST.B, 0), C: payStream([0.76, 2.73, 0], DEST.C, 1) };
  const beam = new Stream([[0, 9, -5], [0, 5, -3.5], [0, 2.2, -1.4], [0, 0.6, -0.3], [0, 0, 0]], { count: 360, spread: 0.1, speed: 0.55, taper: 0.7, parent: root, boost: 2 });
  const blocked = new Stream([[-6.5, -4.6, 2.5], [-4.6, -3.2, 1.4], [-3.3, -2.0, 0.6], [-2.4, -1.4, 0.2], [-1.97, -1.14, 0]], { count: 220, spread: 0.12, speed: 0.6, parent: root, color: WHITE, boost: 1.3 });

  // ---------- ecosystem ----------
  const eco: { personal: DestNode[]; business: DestNode[]; streams: Stream[] } = { personal: [], business: [], streams: [] };
  [-1, 1].forEach((side) => {
    for (let i = 0; i < 5; i++) {
      const y = (i - 2) * 1.7;
      const pos: Vec3 = [side * (8 + Math.abs(i - 2) * 0.9), y, -1];
      const n = makeNode(pos);
      (side < 0 ? eco.personal : eco.business).push(n);
      eco.streams.push(new Stream([[side * 2.0, y * 0.2, 0], [side * 4.6, y * 0.55, -0.5], [side * 6.8, y * 0.9, -0.9], pos], { count: 160, spread: 0.1, speed: 0.3, parent: root, boost: 1.6 }));
    }
  });

  // ---------- world streams ----------
  const intro = new Stream([[-9, -3, 62], [-5, -1.5, 40], [-2, -0.6, 20], [-0.6, -0.2, 8], [0, 0, 0.5]], { count: 1000, spread: 0.9, speed: 0.045, taper: 0.9, boost: 1.5 });
  const chaos: Stream[] = [];
  const chaosEnds: THREE.Vector3[] = [];
  {
    const r = rng(11);
    const C = [-22, 0, 4] as const;
    for (let i = 0; i < 7; i++) {
      let p: number[] = [C[0] + (r() - 0.5) * 14, C[1] + (r() - 0.5) * 7, C[2] + (r() - 0.5) * 10];
      const pts: Vec3[] = [[p[0]!, p[1]!, p[2]!]];
      let dir = [r() - 0.5, (r() - 0.5) * 0.6, r() - 0.5];
      for (let j = 0; j < 4; j++) {
        dir = dir.map((v) => v + (r() - 0.5) * 1.2);
        const L = Math.hypot(...dir) || 1;
        p = p.map((v, q) => v + (dir[q]! / L) * 3 + (r() - 0.5) * 1.2);
        pts.push([p[0]!, p[1]!, p[2]!]);
      }
      const s = new Stream(pts, { count: 190, spread: 0.14, speed: 0.2 + r() * 0.15, color: i % 2 ? GREY : GREEN, boost: i % 2 ? 1 : 1.5 });
      chaos.push(s);
      chaosEnds.push(s.end());
    }
  }
  const converge = chaosEnds.slice(0, 4).map((e, i) =>
    new Stream([[e.x, e.y, e.z], [-12 + i, 1 - i * 0.5, 8], [-3.5, 0.4 * (i - 1.5), 3], [0, 0, 0]], { count: 300, spread: 0.25, speed: 0.25, taper: 0.9, boost: 1.6 }));
  const finals: Stream[] = [];
  for (let i = 0; i < 6; i++) {
    const th = (i / 6) * 6.283 + 0.4;
    const s: Vec3 = [Math.cos(th) * 26, Math.sin(th) * 11, -18 + (i % 2) * 22];
    finals.push(new Stream([s, [s[0] * 0.5, s[1] * 0.45 + 1, s[2] * 0.5], [s[0] * 0.15, s[1] * 0.12, s[2] * 0.15 + 1], [0, 0, 0]], { count: 320, spread: 0.5, speed: 0.1, taper: 0.95, boost: 1.5 }));
  }

  // monetary tiles
  const TILES = Math.round(70 * DENS);
  const tileMat = new T.MeshPhysicalMaterial({ color: 0x1b211d, metalness: 1, roughness: 0.22, emissive: 0x0b4a30, emissiveIntensity: 0.8, envMapIntensity: 0.9 });
  const tiles = new T.InstancedMesh(new T.BoxGeometry(0.2, 0.12, 0.01), tileMat, TILES);
  tiles.frustumCulled = false;
  scene.add(tiles);
  const tph = Array.from({ length: TILES }, () => [Math.random(), (Math.random() - 0.5) * 2.2, (Math.random() - 0.5) * 1.6, (Math.random() - 0.5) * 2.2, Math.random() * 6] as const);
  const dummy = new T.Object3D();

  // ---------- label anchors (3D → screen) ----------
  const tmp = new T.Vector3();
  const tmp2 = new T.Vector3();
  const nodeWorld = (n: DestNode) => n.g.getWorldPosition(tmp2).clone();
  const compAnchor = (c: { dir: THREE.Vector3; g: THREE.Group }, out: number) => () => root.localToWorld(c.dir.clone().multiplyScalar(out).add(c.g.position));
  const anchors: Record<string, () => THREE.Vector3> = {
    owe: compAnchor(engine.OBL, 2.35), protect: compAnchor(engine.RES, 2.2), use: compAnchor(AV, 2.35),
    destA: () => nodeWorld(dests.A), destB: () => nodeWorld(dests.B), destC: () => nodeWorld(dests.C),
    personal: () => root.localToWorld(new T.Vector3(-8.6, 4.9, -1)), business: () => root.localToWorld(new T.Vector3(8.6, 4.9, -1)),
  };
  chaosEnds.slice(0, 6).forEach((e, i) => { anchors['chaos' + i] = () => e; });
  eco.personal.forEach((n, i) => { anchors['p' + i] = () => nodeWorld(n); });
  eco.business.forEach((n, i) => { anchors['b' + i] = () => nodeWorld(n); });

  // ---------- camera rig (Catmull-Rom through the keyframes) ----------
  const CP = CAM.map((k) => ({ p: k[0], a: new T.Vector3(...k[1]), b: new T.Vector3(...k[2]) }));
  const cr = (out: THREE.Vector3, p0: THREE.Vector3, p1: THREE.Vector3, p2: THREE.Vector3, p3: THREE.Vector3, t: number) => {
    const t2 = t * t, t3 = t2 * t;
    for (const c of ['x', 'y', 'z'] as const) {
      out[c] = 0.5 * (2 * p1[c] + (-p0[c] + p2[c]) * t + (2 * p0[c] - 5 * p1[c] + 4 * p2[c] - p3[c]) * t2 + (-p0[c] + 3 * p1[c] - 3 * p2[c] + p3[c]) * t3);
    }
    return out;
  };
  const camPos = new T.Vector3();
  const camTgt = new T.Vector3();
  const camAt = (p: number) => {
    let i = 1;
    while (i < CP.length - 1 && p > CP[i]!.p) i++;
    const k1 = CP[i - 1]!, k2 = CP[i]!, k0 = CP[Math.max(0, i - 2)]!, k3 = CP[Math.min(CP.length - 1, i + 1)]!;
    let t = clamp((p - k1.p) / (k2.p - k1.p));
    t = t + (t * t * (3 - 2 * t) - t) * 0.55;
    cr(camPos, k0.a, k1.a, k2.a, k3.a, t);
    cr(camTgt, k0.b, k1.b, k2.b, k3.b, t);
  };

  // Bounding box of the execution scene's text column (cached; layout only changes on resize / font load).
  let textBox: { rect: DOMRect | null; at: number } = { rect: null, at: -1e9 };
  const textRect = (): DOMRect | null => {
    const now = performance.now();
    if (now - textBox.at > 500) {
      const sec = host.closest('[data-stage]')?.querySelector<HTMLElement>('[data-screen-label="06 Execution"]');
      textBox = { rect: sec ? sec.getBoundingClientRect() : null, at: now };
    }
    return textBox.rect;
  };

  // Tight box around the words of the intelligence scene (its section is much wider than the text in it).
  let words: { rect: { top: number; right: number; bottom: number } | null; at: number } = { rect: null, at: -1e9 };
  const wordsRect = () => {
    const now = performance.now();
    if (now - words.at > 500) {
      const range = document.createRange();
      const boxes = [...(host.closest('[data-stage]')?.querySelectorAll('[data-screen-label="04 Intelligence"] [data-line]') ?? [])].map((line) => {
        range.selectNodeContents(line);
        return range.getBoundingClientRect();
      });
      words = {
        at: now,
        rect: boxes.length ? { top: Math.min(...boxes.map((b) => b.top)), right: Math.max(...boxes.map((b) => b.right)), bottom: Math.max(...boxes.map((b) => b.bottom)) } : null,
      };
    }
    return words.rect;
  };

  let W = innerWidth;
  let H = innerHeight;
  function resize() {
    textBox.at = -1e9;
    words.at = -1e9;
    W = innerWidth;
    H = innerHeight;
    camera.aspect = W / H;
    camera.fov = W < 760 ? 52 : 40;
    camera.updateProjectionMatrix();
    renderer.setSize(W, H);
    composer.setSize(W, H);
    bloom.setSize(W / (LITE ? 4 : 2), H / (LITE ? 4 : 2));
    for (const L of labels) L.minY = undefined; // label clamp depends on viewport + font metrics
  }

  function render(p: number, pc: number, el: number, dt: number) {
    const t = el;
    // camera
    camAt(pc);
    const introK = 1 - ease(clamp(el / 3.8));
    camPos.z += introK * 30 * (1 - ss(0, 0.05, p));
    if (W / H < 0.85) {
      const dx = camTgt.x * 0.9;
      camTgt.x -= dx;
      camPos.x -= dx;
      camPos.sub(camTgt).multiplyScalar(1.55).add(camTgt);
      camTgt.y -= 1.1 * (1 - win(p, 0.67, 0.75, 0.02));
    }
    const par = st.reduced ? 0 : 0.22;
    camPos.x += st.smx * par;
    camPos.y -= st.smy * par * 0.6;
    camera.position.copy(camPos);
    camera.lookAt(camTgt);
    renderer.toneMappingExposure = kf(EXP, p);
    dustMat.uniforms.uTime!.value = t;

    // phases
    const s3 = loc(p, 0.175, 0.26), s5 = loc(p, 0.35, 0.43), s6 = loc(p, 0.43, 0.6), s10 = loc(p, 0.85, 0.93);
    const w7 = win(p, 0.6, 0.68, 0.02);
    const ph7 = fract(t / 5.5);
    const glow = ss(0.4, 2.8, el) * kf(GLOW, p);
    const ex = kf(EX, p);
    const shield = kf(SH, p) + 0.3 * w7;
    const flash = bump(p, EV.blk, 0.004) + 0.7 * bump(p, EV.bBlk, 0.004);
    let pulse = bump(p, EV.d1, 0.004) + bump(p, EV.d2, 0.004) + bump(p, EV.dep2, 0.004) + w7 * bump(ph7, 0.28, 0.04);
    const evalPh = win(s10, 0.33, 0.68, 0.05) * win(p, 0.85, 0.93, 0.01);
    pulse += evalPh * (0.5 + 0.5 * Math.sin(t * 6));
    const exePh = win(s10, 0.64, 1.2, 0.05) * win(p, 0.85, 0.93, 0.01);
    const obsPh = win(s10, -0.2, 0.37, 0.05) * win(p, 0.85, 0.93, 0.01);
    const hl: [number, number, number] = [
      win(p, 0.278, 0.35) + 0.8 * win(p, 0.43, 0.6, 0.02) + exePh + 0.5 * w7,
      win(p, 0.293, 0.35) + 1.2 * win(p, 0.35, 0.43),
      win(p, 0.308, 0.35) + 0.4 * w7,
    ];

    // engine
    const sway = st.reduced ? 0 : 1 - 0.8 * win(p, 0.43, 0.6, 0.02);
    engine.update({ t, dt, glow, ex, shield, flash, pulse, hl, spin: 1 + 3 * evalPh, sway, yaw: st.smx * 0.04, reduced: st.reduced });
    availFlow.set(0, 1, glow * (0.55 + 0.6 * hl[2]));

    // beam (deposits)
    const cands: Packet[] = [packet(s3, 0.06, 0.3), packet(s3, 0.38, 0.66), packet(s6, 0.44, 0.58)]
      .filter((c): c is Packet => c !== null)
      .map((c) => ({ ...c, op: c.op * win(p, 0.17, 0.6, 0.005) }));
    if (w7 > 0) {
      const c = packet(ph7, 0, 0.3);
      if (c) cands.push({ ...c, op: c.op * w7 });
    }
    if (obsPh > 0) cands.push({ tail: 0, head: 1, op: obsPh });
    const fin = ss(0.935, 0.975, p);
    if (fin > 0) cands.push({ tail: 0, head: 1, op: fin * 0.7 });
    const bc = cands.sort((a, b) => b.op - a.op)[0] || OFF;
    beam.set(bc.tail, bc.head, bc.op);

    // payments
    const dv = win(p, 0.432, 0.668, 0.02);
    const pv = win(p, 0.43, 0.6, 0.005);
    const pA = packet(s6, 0.12, 0.28, 0.5);
    const pa7 = w7 > 0 ? packet(ph7, 0.3, 0.55, 0.5) : null;
    let A: Packet = pA ? { ...pA, op: pA.op * pv } : OFF;
    if (pa7 && pa7.op * w7 > A.op) A = { ...pa7, op: pa7.op * w7 };
    if (exePh > 0) A = { tail: 0, head: 1, op: Math.max(A.op, exePh) };
    pay.A.set(A.tail, A.head, A.op);
    let B: Packet = OFF;
    if (s6 > 0.29 && s6 < 0.84) {
      const head = s6 < 0.6 ? 0.45 * ss(0.29, 0.36, s6) : 0.45 + 0.55 * ss(0.6, 0.7, s6);
      B = { tail: ss(0.7, 0.8, s6), head, op: pv * (1 - ss(0.78, 0.84, s6)) * (s6 < 0.6 ? 0.55 + 0.2 * Math.sin(t * 4) : 1) };
    }
    const pb7 = w7 > 0 ? packet(ph7, 0.45, 0.7, 0.5) : null;
    if (pb7 && pb7.op * w7 > B.op) B = { ...pb7, op: pb7.op * w7 };
    if (exePh > 0) B = { tail: 0, head: 1, op: Math.max(B.op, exePh) };
    pay.B.set(B.tail, B.head, B.op);
    let Cc: Packet = OFF;
    if (s6 > 0.84) Cc = { tail: 0, head: 0.12, op: pv * (0.4 + 0.25 * Math.sin(t * 3)) };
    const pc7 = w7 > 0 ? packet(ph7, 0.6, 0.85, 0.5) : null;
    if (pc7 && pc7.op * w7 > Cc.op) Cc = { ...pc7, op: pc7.op * w7 };
    if (exePh > 0) Cc = { tail: 0, head: 1, op: Math.max(Cc.op, exePh) };
    pay.C.set(Cc.tail, Cc.head, Cc.op);

    // destination nodes
    Object.values(dests).forEach((n) => n.g.scale.setScalar(Math.max(0.001, ease(dv))));
    if (dv > 0) {
      const es = execState(s6);
      const col = (k: 'A' | 'B' | 'C', s: string): [number, number] =>
        s === 'Paid' ? [GREEN, 1.4 + 2.5 * bump(p, k === 'A' ? EV.aPaid : EV.bPaid, 0.004)]
          : s === 'Settling' ? [WHITE, 1 + 0.4 * Math.sin(t * 8)]
            : s === 'Pending' || s === 'Queued' ? [GREY, 0.45 + 0.25 * Math.sin(t * 2.5)]
              : [WHITE, 0.45];
      (['A', 'B', 'C'] as const).forEach((k) => {
        let [c, l] = col(k, es[k]);
        if (w7 > 0) {
          const ph = { A: 0.55, B: 0.7, C: 0.85 }[k];
          const b = bump(ph7, ph, 0.04) * w7;
          if (b > 0.05) { c = GREEN; l = Math.max(l, 1.4 + 2 * b); }
        }
        setNode(dests[k], c, l * glow);
      });
    }

    // blocked attempt (scene 05)
    blocked.set(Math.max(0, ss(0.25, 0.5, s5) * 0.8 - 0.5), ss(0.25, 0.5, s5) * 0.8, win(s5, 0.2, 0.85, 0.06) * win(p, 0.35, 0.43, 0.004));

    // ecosystem
    const ev = win(p, 0.672, 0.76, 0.02);
    const eh = ss(0.68, 0.712, p);
    eco.streams.forEach((s) => s.set(0, eh, ev));
    [...eco.personal, ...eco.business].forEach((n, i) => {
      n.g.scale.setScalar(Math.max(0.001, ease(ev) * 0.7));
      if (ev > 0) setNode(n, i % 5 === 2 ? GREEN : WHITE, (0.6 + 0.9 * bump(fract(t / 3 + i * 0.17), 0.5, 0.08)) * glow);
    });

    // world streams
    const iv = ss(0.3, 2.2, el) * (1 - ss(0.06, 0.1, p));
    intro.set(0, 1, iv * 0.9);
    chaos.forEach((s, i) => {
      let op = win(p, 0.078, 0.178, 0.018);
      if (i % 3 === 1) op *= 0.2 + 0.8 * ss(-0.2, 0.4, Math.sin(t * 0.9 + i * 2));
      s.set(0, i % 3 === 2 ? 0.62 : 1, op);
    });
    converge.forEach((s) => s.set(0, ss(0.135, 0.18, p), win(p, 0.135, 0.22, 0.015)));
    finals.forEach((s) => s.set(0, 1, fin));

    // tiles
    const tv = Math.max(iv, fin * 0.8);
    tiles.visible = tv > 0.01;
    if (tiles.visible) {
      const tb = intro.tb, N = intro.N;
      for (let i = 0; i < TILES; i++) {
        const [ph, ox, oy, oz, rs] = tph[i]!;
        const u = fract(ph + t * 0.03);
        const x = u * N;
        const i0 = Math.min(N - 1, x | 0);
        const fr = x - i0;
        const j = i0 * 3;
        const tp = 1 - 0.9 * u;
        let px = tb[j]! + (tb[j + 3]! - tb[j]!) * fr + ox * tp;
        let py = tb[j + 1]! + (tb[j + 4]! - tb[j + 1]!) * fr + oy * tp;
        let pz = tb[j + 2]! + (tb[j + 5]! - tb[j + 2]!) * fr + oz * tp;
        if (fin > iv) {
          const th = ph * 6.283;
          const R = 22 * (1 - u);
          px = Math.cos(th) * R;
          py = Math.sin(th) * R * 0.45;
          pz = (oz - 6) * (1 - u);
        }
        dummy.position.set(px, py, pz);
        dummy.rotation.set(t * 0.4 + rs, t * 0.3 + rs * 2, rs);
        dummy.scale.setScalar(tv * ss(0, 0.1, u) * (1 - ss(0.85, 1, u)) + 0.0001);
        dummy.updateMatrix();
        tiles.setMatrixAt(i, dummy.matrix);
      }
      tiles.instanceMatrix.needsUpdate = true;
    }

    for (const s of streams) s.update(t);
    composer.render();

    // projected labels
    let protectBox: { left: number; right: number; top: number; bottom: number } | null = null;
    for (const L of labels) {
      let a = win(p, L.a0, L.a1, 0.012);
      const fn = anchors[L.name];
      if (a > 0.001 && fn) {
        tmp.copy(fn()).project(camera);
        if (tmp.z > 1 || Math.abs(tmp.x) > 1.2 || Math.abs(tmp.y) > 1.2) a = 0;
      } else a = 0;
      const vis = a > 0.001;
      if (vis !== L.vis) {
        L.el.style.visibility = vis ? 'visible' : 'hidden';
        L.vis = vis;
      }
      if (!vis) continue;
      L.el.style.opacity = a.toFixed(3);
      if (L.minY === undefined) L.minY = ((L.el.firstElementChild as HTMLElement | null)?.getBoundingClientRect().height || 0) + 84;
      let px = (tmp.x * 0.5 + 0.5) * W;
      let py = Math.max(L.minY, (-tmp.y * 0.5 + 0.5) * H);
      // Payment-destination labels sit above their nodes; on narrow or short screens that is exactly where the
      // scene's text column lives. Slide the label clear of the text (or lift it above) instead of overprinting it.
      if (L.name.startsWith('dest')) {
        const box = L.el.firstElementChild as HTMLElement | null;
        const r = textRect();
        if (box && r) {
          const w = box.offsetWidth, h = box.offsetHeight;
          const bottom = py - 30, top = bottom - h;
          if (bottom > r.top - 8 && top < r.bottom + 8 && px - w / 2 < r.right + 12) {
            if (r.right + 12 + w <= W - 8) px = r.right + 12 + w / 2;
            else py = Math.max(L.minY, r.top - 8 + 30);
          }
        }
      }
      // The labels naming the engine's three parts: keep them on screen (clear of a scrollbar), lift "protect" above
      // the scene's words, and keep "use" off "protect". The offsets match how each label is anchored in the markup;
      // the markup lists "protect" before "use".
      if (L.name === 'owe' || L.name === 'protect' || L.name === 'use') {
        const box = L.el.firstElementChild as HTMLElement | null;
        if (box) {
          const w = box.offsetWidth, h = box.offsetHeight;
          const before = L.name === 'owe' ? w / 2 : L.name === 'protect' ? 0.3 * w : 0;
          px = Math.max(8 + before, Math.min(px, document.documentElement.clientWidth - 8 - (w - before)));
          if (L.name === 'protect') {
            const r = wordsRect();
            if (r && py < r.bottom + 8 && py + h > r.top - 8 && px - before < r.right + 12) py = Math.max(L.minY, r.top - 12 - h);
            protectBox = { left: px - before, right: px - before + w, top: py, bottom: py + h };
          } else if (L.name === 'use' && protectBox && px < protectBox.right && px + w > protectBox.left && py - h / 2 < protectBox.bottom && py + h / 2 > protectBox.top) {
            py = protectBox.top - 10 - h / 2;
          }
        }
      }
      L.el.style.transform = `translate3d(${px.toFixed(1)}px,${py.toFixed(1)}px,0)`;
    }
  }

  if (import.meta.env.DEV || /[?&]debug\b/.test(location.search)) {
    (window as unknown as Record<string, unknown>).__flowGL = { scene, camera, composer, bloom, renderer, engine, streams };
  }

  return {
    render,
    resize,
    setBloom: (v: number) => { bloom.strength = v; },
    dispose() {
      streams.forEach((s) => { s.obj.geometry.dispose(); s.obj.material.dispose(); });
      renderer.dispose();
      composer.dispose();
      renderer.domElement.remove();
    },
  };
}
