// FLOW Engine — the signature brand asset (three.js).
// Shared by the landing film and the dashboard's compact engine so both stay visually identical.
//
//   const engine = createFlowEngine({ lite });
//   scene.add(engine.root);
//   engine.update({ t, dt, glow, ex, shield, flash, pulse, hl: [obligations, reserve, available], … });
//
// `lite` is a simplified build for phones / low-power GPUs (fewer segments, no transmission).
import * as THREE from 'three';

const clamp = (x: number, a = 0, b = 1) => (x < a ? a : x > b ? b : x);

export const FLOW_COLORS = {
  void: 0x050706,
  charcoal: 0x101512,
  graphite: 0x1b211d,
  green: 0x27d98a,
  emerald: 0x087f54,
  white: 0xf4f7f4,
  grey: 0x929c95,
  dim: 0x173f2e,
} as const;

export interface EngineState {
  t?: number;
  dt?: number;
  glow?: number;
  ex?: number;
  shield?: number;
  flash?: number;
  pulse?: number;
  hl?: [number, number, number];
  spin?: number;
  sway?: number;
  yaw?: number;
  reduced?: boolean;
}

export type LightMaterial = THREE.MeshBasicMaterial & { userData: { base: THREE.Color; k: number } };

export interface Compartment {
  k: 'obligations' | 'reserve' | 'available';
  a: number;
  g: THREE.Group;
  dir: THREE.Vector3;
  mats: LightMaterial[];
  tips: LightMaterial[];
  spoke: THREE.Mesh;
  spokeL: THREE.Mesh;
  spokeM: LightMaterial;
  frame?: LightMaterial;
  shield?: THREE.Mesh;
  flowPts?: [number, number, number][];
}

export interface DestNode {
  g: THREE.Group;
  ringM: LightMaterial;
  dotM: LightMaterial;
}

export interface FlowEngine {
  root: THREE.Group;
  coreG: THREE.Group;
  comps: Compartment[];
  OBL: Compartment;
  RES: Compartment;
  AV: Compartment;
  update(s: EngineState): void;
  makeNode(pos: [number, number, number], scale?: number, parent?: THREE.Object3D): DestNode;
  setNode(n: DestNode, hex: number, level: number): void;
}

export function createFlowEngine({ lite = false }: { lite?: boolean } = {}): FlowEngine {
  const T = THREE;
  const G = FLOW_COLORS.green;
  const W = FLOW_COLORS.white;
  const seg = (n: number) => Math.max(12, Math.round(n * (lite ? 0.45 : 1)));
  const D = Math.PI / 180;
  const SPAN = 48 * D;

  const metal = new T.MeshPhysicalMaterial({ name: 'flow_dark_metal', color: 0x141a17, metalness: 1, roughness: 0.3, clearcoat: 0.6, clearcoatRoughness: 0.22, envMapIntensity: 0.6 });
  const metal2 = new T.MeshPhysicalMaterial({ name: 'flow_graphite_metal', color: 0x3b4640, metalness: 1, roughness: 0.36, envMapIntensity: 0.65 });
  // Glass is plain alpha blending in every tier. three.js "transmission" renders the scene a second time into an
  // offscreen buffer; combined with our multisampled half-float composer it produced black pixels that flickered
  // frame-to-frame from Execution through Ecosystem (measured: zero flicker once transmission is off).
  // depthWrite is off so the glass never hides the funds / core behind it.
  const glass = new T.MeshPhysicalMaterial({
    name: 'flow_glass', color: 0xd6f2e4, metalness: 0, roughness: 0.06,
    transparent: true, opacity: lite ? 0.16 : 0.22, envMapIntensity: 1.2, depthWrite: false,
  });

  let ei = 0;
  const emis = (hex: number, k: number, name?: string): LightMaterial => {
    const m = new T.MeshBasicMaterial({ name: name || 'flow_light_' + ei++, color: new T.Color(hex).multiplyScalar(k) }) as LightMaterial;
    m.userData.base = new T.Color(hex);
    m.userData.k = k;
    return m;
  };
  const setE = (m: LightMaterial, l: number) => {
    const v = Math.max(0, m.userData.k * l);
    m.color.copy(m.userData.base).multiplyScalar(v);
  };
  const mesh = (geo: THREE.BufferGeometry, mat: THREE.Material, name: string) => {
    const m = new T.Mesh(geo, mat);
    m.name = name;
    return m;
  };
  const sector = (r0: number, r1: number, a0: number, a1: number, depth: number, bev: number) => {
    const s = new T.Shape();
    s.moveTo(r1 * Math.cos(a0), r1 * Math.sin(a0));
    s.absarc(0, 0, r1, a0, a1, false);
    s.lineTo(r0 * Math.cos(a1), r0 * Math.sin(a1));
    s.absarc(0, 0, r0, a1, a0, true);
    const g = new T.ExtrudeGeometry(s, { depth, bevelEnabled: true, bevelThickness: bev, bevelSize: bev, bevelSegments: lite ? 2 : 4, curveSegments: seg(72) });
    g.translate(0, 0, -depth / 2);
    return g;
  };
  const arc = (R: number, a0: number, a1: number, tube: number, mat: THREE.Material, z: number, name: string) => {
    const m = mesh(new T.TorusGeometry(R, tube, 8, seg(160), a1 - a0), mat, name);
    m.rotation.z = a0;
    m.position.z = z;
    return m;
  };
  // The reserve shield is a cheap additive fresnel shader in every quality tier. (The earlier "lite" variant was
  // a normally-blended standard material: on phones it rendered as a solid dark/green dome that covered the
  // engine and flashed opaque whenever a payment was blocked.)
  const shieldMat = (): THREE.Material => {
    return new T.ShaderMaterial({
      name: 'flow_reserve_shield',
      uniforms: { uColor: { value: new T.Color(G) }, uOp: { value: 0 }, uT: { value: 0 } },
      vertexShader: 'varying vec3 vN;varying vec3 vV;varying vec3 vP;void main(){vec4 mv=modelViewMatrix*vec4(position,1.);vN=normalize(normalMatrix*normal);vV=normalize(-mv.xyz);vP=position;gl_Position=projectionMatrix*mv;}',
      fragmentShader: 'uniform vec3 uColor;uniform float uOp;uniform float uT;varying vec3 vN;varying vec3 vV;varying vec3 vP;void main(){float f=pow(clamp(1.0-abs(dot(vN,vV)),0.0,1.0),2.4);float b=0.5+0.5*sin(vP.y*30.0-uT*1.6);gl_FragColor=vec4(uColor*2.2,(f*.85+.12*b*f)*uOp);}',
      transparent: true, depthWrite: false, blending: T.AdditiveBlending, side: T.DoubleSide,
    });
  };

  const root = new T.Group();
  root.name = 'FLOW_Engine';

  // ---- core: the decision engine
  const coreG = new T.Group();
  coreG.name = 'core';
  root.add(coreG);
  const coreM = emis(G, 2.4, 'flow_core_light');
  coreG.add(mesh(new T.SphereGeometry(0.24, seg(48), seg(32)), coreM, 'core_light'));
  coreG.add(mesh(new T.SphereGeometry(0.46, seg(64), seg(48)), glass, 'core_glass_shell'));
  const gA = new T.Group();
  const gB = new T.Group();
  gA.name = 'core_gimbal_a';
  gB.name = 'core_gimbal_b';
  coreG.add(gA, gB);
  const ringGeo = new T.TorusGeometry(0.68, 0.03, 20, seg(180));
  gA.add(mesh(ringGeo, metal2, 'gimbal_ring_a'));
  gB.add(mesh(ringGeo, metal2, 'gimbal_ring_b'));
  gB.rotation.x = Math.PI / 2;
  const eqM = emis(G, 1.3, 'flow_core_equator');
  gA.add(mesh(new T.TorusGeometry(0.6, 0.005, 8, seg(160)), eqM, 'core_equator'));
  const hub = mesh(new T.TorusGeometry(0.98, 0.055, 24, seg(220)), metal, 'hub_ring');
  hub.position.z = -0.15;
  root.add(hub);
  const hubLineM = emis(G, 0.7, 'flow_hub_line');
  const hubLine = mesh(new T.TorusGeometry(0.98, 0.006, 8, seg(220)), hubLineM, 'hub_line');
  hubLine.position.z = -0.088;
  root.add(hubLine);
  const disc = mesh(new T.CylinderGeometry(0.95, 0.95, 0.12, seg(96)), metal, 'hub_backplate');
  disc.rotation.x = Math.PI / 2;
  disc.position.z = -0.4;
  root.add(disc);
  const coreLight = new T.PointLight(G, 5, 8, 2);
  coreLight.name = 'core_point_light';
  coreG.add(coreLight);

  // ---- three compartments, one coordinated machine
  const comps: Compartment[] = [];
  const defs: { k: Compartment['k']; a: number }[] = [
    { k: 'obligations', a: 90 },
    { k: 'reserve', a: 210 },
    { k: 'available', a: 330 },
  ];
  defs.forEach((d) => {
    const a = d.a * D;
    const g = new T.Group();
    g.name = 'compartment_' + d.k;
    root.add(g);
    const spM = emis(G, 0.9, 'flow_spoke_light_' + d.k);
    const c: Compartment = {
      k: d.k, a, g, dir: new T.Vector3(Math.cos(a), Math.sin(a), 0), mats: [], tips: [],
      spoke: mesh(new T.CylinderGeometry(0.026, 0.026, 1, 12), metal2, 'spoke_' + d.k),
      spokeL: mesh(new T.CylinderGeometry(0.009, 0.009, 1, 8), spM, 'spoke_light_' + d.k),
      spokeM: spM,
    };
    if (d.k === 'obligations') {
      g.add(mesh(sector(1.08, 1.78, a - SPAN, a + SPAN, 0.72, 0.05), metal, 'obligations_body'));
      [1.27, 1.43, 1.59].forEach((R, i) => {
        const m = emis(0xe6f4ec, 0.9, 'flow_obligation_channel_' + i);
        const sp = SPAN - 0.1 - i * 0.03;
        g.add(arc(R, a - sp, a + sp, 0.012, m, 0.42, 'obligation_channel_' + i));
        c.mats.push(m);
      });
      [22, 0, -22].forEach((o2, i) => {
        const an = a + o2 * D;
        const cy = mesh(new T.CylinderGeometry(0.05, 0.075, 0.24, 24), metal2, 'payment_outlet_' + i);
        cy.position.set(Math.cos(an) * 1.9, Math.sin(an) * 1.9, 0);
        cy.rotation.z = an - Math.PI / 2;
        g.add(cy);
        const tm = emis(G, 1.6, 'flow_outlet_tip_' + i);
        const tip = mesh(new T.SphereGeometry(0.045, 16, 12), tm, 'payment_outlet_tip_' + i);
        tip.position.set(Math.cos(an) * 2.03, Math.sin(an) * 2.03, 0);
        g.add(tip);
        c.tips.push(tm);
      });
    }
    if (d.k === 'reserve') {
      g.add(mesh(sector(1.08, 1.78, a - SPAN, a + SPAN, 0.72, 0.05), metal, 'reserve_body'));
      const ch = mesh(sector(1.2, 1.66, a - SPAN + 0.1, a + SPAN - 0.1, 0.26, 0.03), glass, 'reserve_chamber_glass');
      ch.position.z = 0.5;
      g.add(ch);
      const fund = emis(0x1fbf7a, 1.1, 'flow_reserve_funds');
      const fm = mesh(sector(1.3, 1.56, a - SPAN + 0.2, a + SPAN - 0.2, 0.1, 0.01), fund, 'reserve_protected_funds');
      fm.position.z = 0.5;
      g.add(fm);
      c.mats.push(fund);
      c.frame = emis(G, 0.8, 'flow_reserve_boundary');
      g.add(arc(1.14, a - SPAN + 0.06, a + SPAN - 0.06, 0.008, c.frame, 0.67, 'reserve_boundary_inner'));
      g.add(arc(1.72, a - SPAN + 0.06, a + SPAN - 0.06, 0.008, c.frame, 0.67, 'reserve_boundary_outer'));
      const sh = mesh(new T.SphereGeometry(1.0, seg(64), seg(48)), shieldMat(), 'reserve_shield');
      sh.position.copy(c.dir).multiplyScalar(1.43);
      sh.visible = false;
      g.add(sh);
      c.shield = sh;
    }
    if (d.k === 'available') {
      const bp = mesh(sector(1.08, 1.78, a - SPAN, a + SPAN, 0.1, 0.02), metal, 'available_backplate');
      bp.position.z = -0.32;
      g.add(bp);
      for (let i = 0; i < 7; i++) {
        const an = a - SPAN + ((i + 0.5) / 7) * 2 * SPAN;
        const f = mesh(new T.BoxGeometry(0.66, 0.03, 0.62), metal2, 'available_fin_' + i);
        f.position.set(Math.cos(an) * 1.43, Math.sin(an) * 1.43, 0);
        f.rotation.z = an;
        g.add(f);
      }
      [1.78, 1.08].forEach((R, i) => [0.3, -0.3].forEach((z, j) => g.add(arc(R, a - SPAN, a + SPAN, 0.03, metal2, z, `available_rim_${i}_${j}`))));
      const am = emis(G, 0.9, 'flow_available_edge');
      g.add(arc(1.78, a - SPAN, a + SPAN, 0.008, am, 0.34, 'available_edge_light'));
      c.mats.push(am);
      c.flowPts = [];
      for (let j = 0; j <= 14; j++) {
        const an = a - SPAN + 0.05 + (j / 14) * (2 * SPAN - 0.1);
        const r = 1.43 + Math.sin(j * 1.1) * 0.12;
        c.flowPts.push([Math.cos(an) * r, Math.sin(an) * r, Math.sin(j * 1.3) * 0.2]);
      }
    }
    c.spoke.position.z = -0.22;
    c.spokeL.position.z = -0.19;
    root.add(c.spoke, c.spokeL);
    comps.push(c);
  });
  const [OBL, RES, AV] = comps as [Compartment, Compartment, Compartment];

  const layout = (ex: number) => {
    const off = ex * 0.85;
    comps.forEach((c) => {
      c.g.position.copy(c.dir).multiplyScalar(off);
      const r0 = 0.7;
      const r1 = 1.08 + off;
      const L = r1 - r0;
      const mid = (r0 + r1) / 2;
      [c.spoke, c.spokeL].forEach((s) => {
        s.position.x = c.dir.x * mid;
        s.position.y = c.dir.y * mid;
        s.rotation.z = c.a - Math.PI / 2;
        s.scale.y = L;
      });
    });
  };
  layout(0);

  function update(s: EngineState) {
    const glow = s.glow ?? 1;
    const pulse = s.pulse || 0;
    const hl = s.hl || [0, 0, 0];
    const ex = s.ex || 0;
    const shield = s.shield || 0;
    const flash = s.flash || 0;
    const t = s.t || 0;
    const dt = s.dt || 0;
    setE(coreM, glow * (1 + 1.8 * pulse) + 0.08 * Math.sin(t * 2));
    coreLight.intensity = 4 * glow * (1 + 2 * pulse);
    const spin = s.spin ?? 1;
    const sr = s.reduced ? 0.2 : 1;
    gA.rotation.y += dt * 0.35 * spin * sr;
    gA.rotation.x += dt * 0.12 * spin * sr;
    gB.rotation.y += dt * 0.25 * spin * sr;
    setE(eqM, glow * (0.8 + pulse));
    setE(hubLineM, glow * (0.5 + 0.5 * pulse));
    layout(ex);
    comps.forEach((c, i) => {
      c.mats.forEach((m) => setE(m, glow * (0.5 + hl[i]! * 1.3)));
      c.tips.forEach((m) => setE(m, glow * (0.35 + hl[i]! * 1.6)));
      setE(c.spokeM, glow * (0.4 + 0.6 * ex + pulse));
    });
    const so = clamp(shield * 0.36 + flash, 0, 1.6);
    const sh = RES.shield!;
    sh.visible = shield + flash > 0.01;
    const mat = sh.material as THREE.ShaderMaterial;
    mat.uniforms.uOp!.value = so;
    mat.uniforms.uT!.value = t;
    setE(RES.frame!, glow * (0.4 + shield * 1.3 + flash * 2.5));
    const sway = s.sway ?? 1;
    root.rotation.y = Math.sin(t * 0.12) * 0.12 * sway + (s.yaw || 0);
    root.rotation.x = Math.sin(t * 0.09) * 0.05 * sway;
  }

  // payment destinations / ecosystem nodes — same material language
  let ni = 0;
  const makeNode = (pos: [number, number, number], _s = 1, parent: THREE.Object3D = root): DestNode => {
    const g = new T.Group();
    g.name = 'destination_' + ni++;
    g.position.set(...pos);
    g.add(mesh(new T.CylinderGeometry(0.2, 0.24, 0.34, 6), metal, g.name + '_body'));
    const ringM = emis(W, 0.5);
    g.add(mesh(new T.TorusGeometry(0.38, 0.012, 8, 96), ringM, g.name + '_ring'));
    const dotM = emis(W, 0.6);
    const dot = mesh(new T.SphereGeometry(0.06, 16, 12), dotM, g.name + '_status');
    dot.position.z = 0.2;
    g.add(dot);
    g.scale.setScalar(0.001);
    parent.add(g);
    return { g, ringM, dotM };
  };
  const setNode = (n: DestNode, hex: number, l: number) => {
    n.ringM.userData.base.set(hex);
    n.dotM.userData.base.set(hex);
    setE(n.ringM, l);
    setE(n.dotM, l * 1.2);
  };

  return { root, coreG, comps, OBL, RES, AV, update, makeNode, setNode };
}
