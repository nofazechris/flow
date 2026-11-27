// Compact, state-driven FLOW Engine for the dashboard. Same geometry and materials as the landing film.
import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { createFlowEngine } from './flowEngine';

export type EngineMode = 'idle' | 'deposit' | 'eligible' | 'executing' | 'deferred' | 'paused';

const clamp = (x: number, a = 0, b = 1) => (x < a ? a : x > b ? b : x);

const TARGETS: Record<EngineMode, { glow: number; ex: number; shield: number; hl0: number; hl1: number; hl2: number; spin: number; beam: number; pay: number }> = {
  idle: { glow: 0.9, ex: 0.3, shield: 0, hl0: 0.2, hl1: 0.25, hl2: 0.35, spin: 1, beam: 0, pay: 0 },
  deposit: { glow: 1.1, ex: 0.35, shield: 0, hl0: 0.3, hl1: 0.3, hl2: 0.5, spin: 2.2, beam: 1, pay: 0 },
  eligible: { glow: 1, ex: 0.5, shield: 0, hl0: 1, hl1: 0.25, hl2: 0.4, spin: 1.6, beam: 0, pay: 0 },
  executing: { glow: 1.1, ex: 0.6, shield: 0, hl0: 1.4, hl1: 0.25, hl2: 0.4, spin: 2.6, beam: 0, pay: 1 },
  deferred: { glow: 0.85, ex: 0.45, shield: 0.9, hl0: 0, hl1: 0.9, hl2: 0.3, spin: 0.8, beam: 0, pay: 0 },
  paused: { glow: 0.16, ex: 0.12, shield: 0, hl0: 0, hl1: 0, hl2: 0, spin: 0, beam: 0, pay: 0 },
};

export function mountMiniEngine(host: HTMLElement) {
  const lite = innerWidth < 860 || (navigator.hardwareConcurrency || 8) <= 4;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const PR = Math.min(devicePixelRatio || 1, lite ? 1.25 : 1.75);
  const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'low-power' });
  renderer.setPixelRatio(PR);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  // Clear to black and screen-blend the canvas: black becomes the card behind it, so the engine sits on any
  // surface colour. (An opaque clear colour passes through tone mapping twice and renders as grey.)
  renderer.setClearColor(0x000000, 1);
  renderer.domElement.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block;mix-blend-mode:screen;';
  host.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.add(new THREE.HemisphereLight(0x1c2e25, 0x050706, 0.5));
  const key = new THREE.DirectionalLight(0xe4ece7, 1.1);
  key.position.set(5, 8, 6);
  scene.add(key);
  const rim = new THREE.DirectionalLight(0x39b878, 1.6);
  rim.position.set(-6, -2, -6);
  scene.add(rim);
  const camera = new THREE.PerspectiveCamera(30, 1, 0.05, 100);
  const composer = new EffectComposer(renderer, new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples: lite ? 0 : 4 }));
  composer.addPass(new RenderPass(scene, camera));
  const bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.75, 0.5, 0.86);
  composer.addPass(bloom);
  composer.addPass(new OutputPass());

  const engine = createFlowEngine({ lite });
  scene.add(engine.root);

  const VS = 'attribute float aA;varying float vA;uniform float uS;void main(){vec4 mv=modelViewMatrix*vec4(position,1.);gl_Position=projectionMatrix*mv;gl_PointSize=min(40.,uS*(40./-mv.z));vA=aA;}';
  const FS = 'uniform vec3 uC;uniform float uO;varying float vA;void main(){float d=length(gl_PointCoord-.5);float a=1.-smoothstep(0.,.5,d);a*=a;gl_FragColor=vec4(uC*(1.+2.*(1.-smoothstep(0.,.16,d))),a*vA*uO);}';

  const makeStream = (points: [number, number, number][], count: number, speed: number, parent: THREE.Object3D = engine.root, closed = false) => {
    const table = new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(...p)), closed).getSpacedPoints(120);
    const n = Math.round(count * (lite ? 0.5 : 1));
    const pos = new Float32Array(n * 3);
    const alpha = new Float32Array(n);
    const phase = Float32Array.from({ length: n }, Math.random);
    const offset = Float32Array.from({ length: n * 3 }, () => (Math.random() - 0.5) * 0.14);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geometry.setAttribute('aA', new THREE.BufferAttribute(alpha, 1));
    const material = new THREE.ShaderMaterial({
      uniforms: { uC: { value: new THREE.Color(0x39b878).multiplyScalar(1.8) }, uO: { value: 0 }, uS: { value: 2.2 * PR } },
      vertexShader: VS, fragmentShader: FS, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    });
    const mesh = new THREE.Points(geometry, material);
    mesh.frustumCulled = false;
    parent.add(mesh);
    return {
      opacity: 0,
      update(t: number) {
        mesh.visible = this.opacity > 0.005;
        if (!mesh.visible) return;
        material.uniforms.uO!.value = this.opacity;
        for (let i = 0; i < n; i++) {
          const f = (phase[i]! + t * speed) % 1;
          const x = f * 120;
          const i0 = Math.min(119, x | 0);
          const fr = x - i0;
          const a = table[i0]!;
          const b = table[i0 + 1]!;
          pos[i * 3] = a.x + (b.x - a.x) * fr + offset[i * 3]!;
          pos[i * 3 + 1] = a.y + (b.y - a.y) * fr + offset[i * 3 + 1]!;
          pos[i * 3 + 2] = a.z + (b.z - a.z) * fr + offset[i * 3 + 2]!;
          alpha[i] = closed ? 1 : Math.min(1, f * 12) * (1 - Math.max(0, (f - 0.85) / 0.15));
        }
        geometry.attributes.position!.needsUpdate = true;
        geometry.attributes.aA!.needsUpdate = true;
      },
    };
  };
  const core = makeStream([[0.36, 0, 0], [0, 0.36, 0], [-0.36, 0, 0], [0, -0.36, 0]], 60, 0.16, engine.coreG, true);
  const availableFlow = makeStream(engine.AV.flowPts!, 160, 0.22, engine.AV.g);
  const beam = makeStream([[0, 7, -4], [0, 3.6, -2.6], [0, 1.4, -0.9], [0, 0, 0]], 220, 0.7);
  const payOut = makeStream([[0, 2.25, 0], [0, 3.2, 0.15], [0.2, 4.4, 0.3], [0.5, 5.6, 0.3]], 200, 0.6);
  const streams = [core, availableFlow, beam, payOut];

  let mode: EngineMode = 'idle';
  let pulse = 0, mx = 0, smx = 0, t = 0, raf = 0, dead = false;
  let last = performance.now();
  const current = { ...TARGETS.idle };

  const resize = () => {
    const w = host.clientWidth || 1;
    const h = host.clientHeight || 1;
    renderer.setSize(w, h, false);
    composer.setSize(w, h);
    bloom.setSize(w / 2, h / 2);
    camera.aspect = w / h;
    camera.position.set(0.9, 0.5, w / h < 1 ? 13 : 10.5);
    camera.lookAt(0, 0.35, 0);
    camera.updateProjectionMatrix();
  };
  const ro = new ResizeObserver(resize);
  ro.observe(host);
  resize();
  const onMove = (e: PointerEvent) => {
    const r = host.getBoundingClientRect();
    mx = clamp((e.clientX - r.left) / r.width) * 2 - 1;
  };
  const onLeave = () => { mx = 0; };
  host.addEventListener('pointermove', onMove);
  host.addEventListener('pointerleave', onLeave);
  let visible = true;
  const io = new IntersectionObserver((entries) => { visible = entries[0]!.isIntersecting; });
  io.observe(host);

  const frame = (now: number) => {
    if (dead) return;
    raf = requestAnimationFrame(frame);
    // A frame's timestamp can be earlier than the mount time, and negative time would index outside the paths.
    const dt = clamp((now - last) / 1000, 0, 0.05);
    last = now;
    if (!visible || document.hidden) return;
    t += dt * (reduced ? 0.4 : 1);
    const target = TARGETS[mode];
    const k = 1 - Math.exp(-dt * 3);
    for (const name of Object.keys(target) as (keyof typeof target)[]) current[name] += (target[name] - current[name]) * k;
    pulse *= Math.exp(-dt * 2.2);
    smx += (mx - smx) * k;
    engine.update({ t, dt: dt * (reduced ? 0.3 : 1), glow: current.glow, ex: current.ex, shield: current.shield, flash: 0, pulse, hl: [current.hl0, current.hl1, current.hl2], spin: current.spin, sway: reduced ? 0 : 0.5, yaw: smx * 0.35 });
    core.opacity = current.glow;
    availableFlow.opacity = current.glow * (0.4 + current.hl2);
    beam.opacity = current.beam;
    payOut.opacity = current.pay;
    streams.forEach((s) => s.update(t));
    composer.render();
  };
  raf = requestAnimationFrame(frame);

  return {
    setMode(next: EngineMode) {
      if (next === mode) return;
      if (next === 'deposit' || next === 'executing') pulse = 1;
      mode = next;
    },
    dispose() {
      dead = true;
      cancelAnimationFrame(raf);
      ro.disconnect();
      io.disconnect();
      host.removeEventListener('pointermove', onMove);
      host.removeEventListener('pointerleave', onLeave);
      composer.dispose();
      pmrem.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      renderer.domElement.remove();
    },
  };
}
