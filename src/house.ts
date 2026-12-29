import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { Sky } from 'three/examples/jsm/objects/Sky.js';

const G = 9.81;

export type Zone = 'city' | 'suburb' | 'village' | 'market' | 'hills';

export interface HouseSpec {
  id: string;
  file: string;
  height: number;
  frontYaw: number;
  zones: Partial<Record<Zone, number>>;
  maxSlopeDeg: number;
  clearance: number;
  massPerArea: number;
  floors: number;
  Ct: number;
  x: number;
  R: number;
  zeta: number;
  ductility: number;
  flammability: number;
  maxCount?: number;
}

export const CATALOG: HouseSpec[] = [
  {
    id: 'suburban', file: 'house1.glb', height: 9, frontYaw: 0, zones: { suburb: 1, village: 0.3 },
    maxSlopeDeg: 8, clearance: 4, massPerArea: 0.45, floors: 2, Ct: 0.0488, x: 0.75, R: 6.5, zeta: 0.07, ductility: 1.2, flammability: 0.7,
  },
  {
    id: 'villa', file: 'house2.glb', height: 9.1, frontYaw: 0, zones: { suburb: 0.7, hills: 1 },
    maxSlopeDeg: 14, clearance: 7, massPerArea: 1.0, floors: 2, Ct: 0.0466, x: 0.9, R: 5, zeta: 0.05, ductility: 1.0, flammability: 0.25, maxCount: 6,
  },
  {
    id: 'medieval', file: 'house3.glb', height: 10, frontYaw: 0, zones: { village: 1, market: 0.6, hills: 0.4 },
    maxSlopeDeg: 12, clearance: 1.5, massPerArea: 0.7, floors: 3, Ct: 0.0488, x: 0.75, R: 3, zeta: 0.1, ductility: 1.1, flammability: 0.85,
  },
  {
    id: 'greenroof', file: 'house4.glb', height: 5, frontYaw: 0, zones: { market: 1, village: 0.4 },
    maxSlopeDeg: 6, clearance: 2, massPerArea: 0.4, floors: 1, Ct: 0.0488, x: 0.75, R: 6, zeta: 0.08, ductility: 1.1, flammability: 0.75,
  },
  {
    id: 'cottage', file: 'house5.glb', height: 6, frontYaw: 0, zones: { village: 0.8, hills: 0.8 },
    maxSlopeDeg: 18, clearance: 3, massPerArea: 0.5, floors: 1, Ct: 0.0488, x: 0.75, R: 3.5, zeta: 0.09, ductility: 1.0, flammability: 0.6,
  },
  {
    id: 'blocks', file: 'buildings.glb', height: 30, frontYaw: 0, zones: { city: 1 },
    maxSlopeDeg: 4, clearance: 10, massPerArea: 1.1, floors: 9, Ct: 0.0488, x: 0.75, R: 4, zeta: 0.05, ductility: 0.8, flammability: 0.15, maxCount: 8,
  },
];

export function rng(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface OBB { x: number; z: number; hw: number; hd: number; yaw: number }

export function obbOverlap(a: OBB, b: OBB): boolean {
  const axes = (o: OBB) => [[Math.cos(o.yaw), -Math.sin(o.yaw)], [Math.sin(o.yaw), Math.cos(o.yaw)]];
  const A = axes(a), B = axes(b);
  const radius = (o: OBB, u: number[][], n: number[]) =>
    o.hw * Math.abs(u[0][0] * n[0] + u[0][1] * n[1]) + o.hd * Math.abs(u[1][0] * n[0] + u[1][1] * n[1]);
  return [...A, ...B].every((n) =>
    Math.abs((b.x - a.x) * n[0] + (b.z - a.z) * n[1]) <= radius(a, A, n) + radius(b, B, n)
  );
}

export interface Terrain {
  height(x: number, z: number): number;
  waterLevel: number;
  zone(x: number, z: number): Zone;
  nearestRoad(x: number, z: number): { x: number; z: number };
}

export function fitGround(t: Terrain, o: OBB) {
  let sxx = 0, szz = 0, sxy = 0, szy = 0, sy = 0, lo = Infinity, hi = -Infinity;
  const c = Math.cos(o.yaw), s = Math.sin(o.yaw);
  for (let i = -2; i <= 2; i++) for (let j = -2; j <= 2; j++) {
    const u = (i / 2) * o.hw, v = (j / 2) * o.hd;
    const dx = u * c + v * s, dz = -u * s + v * c;
    const y = t.height(o.x + dx, o.z + dz);
    sxx += dx * dx; szz += dz * dz; sxy += dx * y; szy += dz * y; sy += y;
    lo = Math.min(lo, y); hi = Math.max(hi, y);
  }
  const a = sxy / sxx, b = szy / szz;
  return { slopeDeg: THREE.MathUtils.radToDeg(Math.atan(Math.hypot(a, b))), mean: sy / 25, lo, hi };
}

export interface Body { spec: HouseSpec; w: number; d: number; h: number; mass: number }

export const Physics = {
  weight: (b: Body) => b.mass * G,
  period: (b: Body) => b.spec.Ct * Math.pow(b.h, b.spec.x),

  baseShear(b: Body, SDS: number, SD1: number, Ie = 1): number {
    const k = b.spec.R / Ie;
    const Cs = Math.max(Math.min(SDS / k, SD1 / (this.period(b) * k)), 0.044 * SDS * Ie, 0.01);
    return Cs * this.weight(b);
  },

  wind(b: Body, v10: number, alpha = 0.22, Cd = 1.3, gust = 0.85) {
    let F = 0, M = 0;
    const n = 8, dz = b.h / n, face = Math.max(b.w, b.d);
    for (let i = 0; i < n; i++) {
      const z = (i + 0.5) * dz;
      const v = v10 * Math.pow(Math.max(z, 4.6) / 10, alpha);
      const f = (0.5 * 1.225 * v * v * Cd * gust * face * dz) / 1000;
      F += f; M += f * z;
    }
    return { F, M };
  },

  snowLoad(pg: number, roofDeg: number, Ce = 1, Ct = 1, Is = 1): number {
    const Cs = THREE.MathUtils.clamp((70 - roofDeg) / 40, 0, 1);
    return 0.7 * Ce * Ct * Is * pg * Cs;
  },

  flood(b: Body, depth: number, vel: number) {
    const h = Math.min(depth, b.h), face = Math.max(b.w, b.d);
    const lateral = (0.5 * 1000 * G * h * h + 0.5 * 1000 * 2 * vel * vel * h) * face / 1000;
    const buoyancy = (1000 * G * b.w * b.d * h * 0.3) / 1000;
    return { lateral, buoyancy };
  },

  stability(b: Body, lateral: number, moment: number, uplift = 0, mu = 0.5) {
    const N = Math.max(this.weight(b) - uplift, 0);
    return {
      overturning: (N * Math.min(b.w, b.d) / 2) / Math.max(moment, 1e-6),
      sliding: (mu * N) / Math.max(lateral, 1e-6),
    };
  },

  bearingCapacity(B: number, L: number, Df: number, c: number, phiDeg: number, gamma = 18): number {
    const p = THREE.MathUtils.degToRad(phiDeg), tan = Math.tan(p);
    const Nq = Math.exp(Math.PI * tan) * Math.tan(Math.PI / 4 + p / 2) ** 2;
    const Nc = phiDeg > 0 ? (Nq - 1) / tan : 5.14;
    const Ng = 2 * (Nq + 1) * tan;
    return c * Nc * (1 + 0.3 * B / L) + gamma * Df * Nq + 0.5 * gamma * B * Ng * (1 - 0.2 * B / L);
  },

  settlement: (q: number, B: number, Es: number, nu = 0.3, Ip = 1.1) => (q * B * (1 - nu * nu) / Es) * Ip,
  beamDeflection: (w: number, L: number, E: number, I: number) => (5 * w * L ** 4) / (384 * E * I),
  eulerBuckling: (E: number, I: number, L: number, K = 1) => (Math.PI ** 2 * E * I) / (K * L) ** 2,

  fragility(drift: number, median: number, beta = 0.5): number {
    if (drift <= 0) return 0;
    const z = Math.log(drift / median) / (beta * Math.SQRT2);
    const t = 1 / (1 + 0.3275911 * Math.abs(z));
    const erf = 1 - t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429)))) * Math.exp(-z * z);
    return 0.5 * (1 + Math.sign(z) * erf);
  },

  damage(drift: number, ductility: number): number {
    return [0.004, 0.008, 0.025, 0.06].reduce((s, m) => s + this.fragility(drift, m * ductility), 0) / 4;
  },

  fireSpread(flammability: number, gap: number, windDot: number, wind: number): number {
    return 0.08 * flammability * Math.exp(-gap / 4) * Math.exp(0.08 * wind * windDot);
  },
};

export class Oscillator {
  u = 0; v = 0; a = 0; peak = 0;
  constructor(public T: number, public zeta: number) {}
  step(ag: number, dt: number): number {
    if (dt <= 0) return this.u;
    const w = (2 * Math.PI) / this.T, c = 2 * this.zeta * w, k = w * w;
    const up = this.u + dt * this.v + (dt * dt / 4) * this.a;
    const vp = this.v + (dt / 2) * this.a;
    this.a = (-ag - c * vp - k * up) / (1 + c * dt / 2 + k * dt * dt / 4);
    this.u = up + (dt * dt / 4) * this.a;
    this.v = vp + (dt / 2) * this.a;
    this.peak = Math.max(this.peak, Math.abs(this.u));
    return this.u;
  }
}

export function groundAccel(t: number, pga: number, duration = 12): number {
  if (t < 0 || t > duration) return 0;
  const env = Math.min(t / 2, 1) * Math.min((duration - t) / 4, 1);
  return pga * G * env * (0.5 * Math.sin(2 * Math.PI * 1.3 * t) + 0.3 * Math.sin(2 * Math.PI * 3.1 * t + 1) + 0.2 * Math.sin(2 * Math.PI * 6.7 * t + 2));
}

export interface Footprint { spec: HouseSpec; w: number; d: number }
export interface Placement { spec: HouseSpec; obb: OBB; w: number; d: number; y: number; plinth: number; score: number }

export function placeHouses(terrain: Terrain, footprints: Footprint[], opts: { size: number; attempts: number; seed: number }): Placement[] {
  const rand = rng(opts.seed), placed: Placement[] = [], boxes: OBB[] = [];
  const order = [...footprints].sort((a, b) => b.w * b.d - a.w * a.d);
  for (const f of order) {
    const tries = Math.ceil(opts.attempts / order.length);
    const limit = f.spec.maxCount ?? Infinity;
    let count = 0;
    for (let i = 0; i < tries && count < limit; i++) {
      const x = (rand() - 0.5) * opts.size, z = (rand() - 0.5) * opts.size;
      const pref = f.spec.zones[terrain.zone(x, z)] ?? 0;
      if (rand() > pref) continue;
      const road = terrain.nearestRoad(x, z);
      const dist = Math.hypot(road.x - x, road.z - z);
      if (dist < f.d / 2 + 4) continue;
      const yaw = Math.atan2(road.x - x, road.z - z);
      const obb: OBB = { x, z, yaw, hw: f.w / 2, hd: f.d / 2 };
      const g = fitGround(terrain, obb);
      if (g.slopeDeg > f.spec.maxSlopeDeg || g.lo < terrain.waterLevel + 0.6) continue;
      const setback = Math.exp(-(((dist - f.d / 2 - 8) / 20) ** 2));
      const score = pref * (1 - g.slopeDeg / (f.spec.maxSlopeDeg + 1)) * setback;
      if (score < 0.12) continue;
      const pad: OBB = { ...obb, hw: obb.hw + f.spec.clearance / 2, hd: obb.hd + f.spec.clearance / 2 };
      if (boxes.some((b) => obbOverlap(pad, b))) continue;
      boxes.push(pad);
      placed.push({ spec: f.spec, obb, w: f.w, d: f.d, y: g.hi, plinth: g.hi - g.lo + 0.4, score });
      count++;
    }
  }
  return placed;
}

export const WEATHER = { uSnow: { value: 0 }, uWet: { value: 0 }, uNight: { value: 0 } };

type HouseUniforms = { uSway: { value: THREE.Vector2 }; uDamage: { value: number }; uBase: { value: number }; uHeight: { value: number } };

const VERT_HEAD = `
uniform vec2 uSway; uniform float uBase, uHeight;
varying vec3 vWPos; varying vec3 vWNormal;`;

const VERT_PROJECT = `
vec4 wp = vec4(transformed, 1.0);
#ifdef USE_INSTANCING
  wp = instanceMatrix * wp;
#endif
wp = modelMatrix * wp;
float hn = clamp((wp.y - uBase) / uHeight, 0.0, 1.0);
wp.xz += uSway * hn * hn;
vWPos = wp.xyz;
vec3 on = objectNormal;
#ifdef USE_INSTANCING
  on = mat3(instanceMatrix) * on;
#endif
vWNormal = normalize(mat3(modelMatrix) * on);
vec4 mvPosition = viewMatrix * wp;
gl_Position = projectionMatrix * mvPosition;`;

const FRAG_HEAD = `
uniform float uGlass, uSnow, uWet, uNight, uDamage, uBase, uHeight;
varying vec3 vWPos; varying vec3 vWNormal;
float h31(vec3 p){ p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x*p.y*p.z*(p.x+p.y+p.z)); }
float vnoise(vec3 x){ vec3 i = floor(x), f = fract(x); f = f*f*(3.0-2.0*f);
  return mix(mix(mix(h31(i),h31(i+vec3(1,0,0)),f.x), mix(h31(i+vec3(0,1,0)),h31(i+vec3(1,1,0)),f.x),f.y),
             mix(mix(h31(i+vec3(0,0,1)),h31(i+vec3(1,0,1)),f.x), mix(h31(i+vec3(0,1,1)),h31(i+vec3(1,1,1)),f.x),f.y), f.z); }
float fbm(vec3 p){ return vnoise(p); }`;

const FRAG_ALBEDO = `
#include <map_fragment>
float hA = max(vWPos.y - uBase, 0.0);
float wall = 1.0 - abs(vWNormal.y);
float lum = dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722));
diffuseColor.rgb *= 0.9 + 0.2 * fbm(vWPos * 0.7);
diffuseColor.rgb *= 1.0 - 0.18 * wall * smoothstep(0.55, 0.85, fbm(vWPos * vec3(3.0, 0.25, 3.0)));
diffuseColor.rgb *= mix(0.55, 1.0, smoothstep(0.0, 1.4, hA));
float crack = 1.0 - smoothstep(0.0, 0.035, abs(fbm(vWPos * 1.7) - 0.5));
diffuseColor.rgb *= 1.0 - 0.85 * crack * step(1.0 - uDamage, fbm(vWPos * 0.35 + 7.0) + 0.15) * step(0.05, uDamage);
float snowMask = uSnow * smoothstep(0.35, 0.75, vWNormal.y + 0.25 * (fbm(vWPos * 2.0) - 0.5));
diffuseColor.rgb *= 1.0 - 0.3 * uWet * (1.0 - snowMask);
diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.86, 0.9, 0.95), snowMask);`;

const FRAG_EMISSIVE = `
#include <emissivemap_fragment>
float cell = step(0.55, h31(floor(vWPos / 1.5)));
float glass = uGlass * (1.0 - smoothstep(0.05, 0.25, lum)) * step(0.7, wall) * step(0.8, hA);
totalEmissiveRadiance += vec3(1.0, 0.62, 0.28) * 2.2 * uNight * cell * glass;`;

function enhanceMaterial(src: THREE.Material, u: HouseUniforms): THREE.MeshStandardMaterial {
  const s = src as THREE.MeshStandardMaterial;
  let m: THREE.MeshStandardMaterial;
  if (s.isMeshStandardMaterial) m = s.clone();
  else {
    m = new THREE.MeshStandardMaterial({
      map: s.map ?? null,
      color: s.color?.clone() ?? 0xffffff,
      transparent: s.transparent,
      opacity: s.opacity,
      alphaTest: s.alphaTest,
      side: s.side,
      roughness: 0.8,
      metalness: 0,
    });
    if (/glass/i.test(s.name)) {
      m.color.set(0x223344);
      m.roughness = 0.08;
      m.metalness = 0.6;
    }
  }
  if (m.map) m.map.anisotropy = 4;
  m.envMapIntensity = 0.9;
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, u, WEATHER, { uGlass: { value: /glass|window/i.test(src.name) ? 1 : 0 } });
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>' + VERT_HEAD)
      .replace('#include <project_vertex>', VERT_PROJECT);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>' + FRAG_HEAD)
      .replace('#include <map_fragment>', FRAG_ALBEDO)
      .replace(
        '#include <roughnessmap_fragment>',
        '#include <roughnessmap_fragment>\nroughnessFactor = mix(mix(roughnessFactor, 0.15, uWet), 0.95, snowMask);'
      )
      .replace('#include <emissivemap_fragment>', FRAG_EMISSIVE);
  };
  m.customProgramCacheKey = () => 'house-v2';
  return m;
}

interface Template extends Footprint { root: THREE.Group }

export async function loadTemplates(base = '/'): Promise<Template[]> {
  const draco = new DRACOLoader().setDecoderPath('https://www.gstatic.com/draco/versioned/decoders/1.5.6/');
  const loader = new GLTFLoader().setDRACOLoader(draco);
  const results = await Promise.allSettled(
    CATALOG.map(async (spec) => {
      const model = (await loader.loadAsync(base + spec.file)).scene;
      model.rotation.y = spec.frontYaw;
      model.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(model);
      const size = box.getSize(new THREE.Vector3());
      const c = box.getCenter(new THREE.Vector3());
      const k = spec.height / Math.max(size.y, 0.001);
      const inner = new THREE.Group();
      inner.add(model);
      inner.scale.setScalar(k);
      inner.position.set(-c.x * k, -box.min.y * k, -c.z * k);
      const root = new THREE.Group().add(inner) as THREE.Group;
      return { spec, root, w: size.x * k, d: size.z * k };
    })
  );
  draco.dispose();
  return results
    .filter((r): r is PromiseFulfilledResult<Template> => r.status === 'fulfilled')
    .map((r) => r.value);
}

export interface House extends Body {
  obb: OBB; object: THREE.LOD; osc: [Oscillator, Oscillator]; uniforms: HouseUniforms; damage: number; baseY: number;
}

const FAR_COLORS: Record<string, number> = {
  suburban: 0x777a7c,
  villa: 0x9a8580,
  medieval: 0x54483a,
  greenroof: 0x5f9a55,
  cottage: 0xa85a40,
  blocks: 0x8d8b86,
};

export class HouseWorld {
  houses: House[] = [];
  private quakeT = Infinity;
  private pga = 0;
  private acc = 0;

  constructor(scene: THREE.Scene, terrain: Terrain, templates: Template[], seed = 7, size = 500, mobile = false) {
    const plinthGeo = new THREE.BoxGeometry(1, 1, 1);
    const plinthMat = new THREE.MeshStandardMaterial({ color: 0x6f6a62, roughness: 0.95 });
    const farMats: Record<string, THREE.Material> = {};
    const attempts = mobile ? 2800 : 6000;
    const lodDist = mobile ? 95 : 170;

    for (const p of placeHouses(terrain, templates, { size, attempts, seed })) {
      const t = templates.find((q) => q.spec === p.spec)!;
      const uniforms: HouseUniforms = {
        uSway: { value: new THREE.Vector2() },
        uDamage: { value: 0 },
        uBase: { value: p.y },
        uHeight: { value: p.spec.height },
      };
      const near = t.root.clone(true);
      const cache = new Map<THREE.Material, THREE.Material>();
      const swap = (m: THREE.Material) => cache.get(m) ?? cache.set(m, enhanceMaterial(m, uniforms)).get(m)!;
      near.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh) return;
        mesh.material = Array.isArray(mesh.material) ? mesh.material.map(swap) : swap(mesh.material);
        mesh.castShadow = !mobile;
        mesh.receiveShadow = !mobile;
      });
      const farMat = farMats[p.spec.id] ??= new THREE.MeshStandardMaterial({ color: FAR_COLORS[p.spec.id], roughness: 0.9 });
      const far = new THREE.Mesh(plinthGeo, farMat);
      far.scale.set(p.w * 0.85, p.spec.height * 0.75, p.d * 0.85);
      far.position.y = far.scale.y / 2;
      const lod = new THREE.LOD();
      lod.addLevel(near, 0).addLevel(new THREE.Group().add(far), lodDist);
      lod.position.set(p.obb.x, p.y, p.obb.z);
      lod.rotation.y = p.obb.yaw;
      const plinth = new THREE.Mesh(plinthGeo, plinthMat);
      plinth.scale.set(p.w, p.plinth, p.d);
      plinth.position.set(p.obb.x, p.y - p.plinth / 2, p.obb.z);
      plinth.rotation.y = p.obb.yaw;
      plinth.receiveShadow = !mobile;
      scene.add(lod, plinth);
      const built = p.spec.id === 'blocks' ? 0.25 : 1;
      const body = { spec: p.spec, w: p.w, d: p.d, h: p.spec.height, mass: p.w * p.d * built * p.spec.floors * p.spec.massPerArea };
      const T = Physics.period(body);
      this.houses.push({
        ...body,
        obb: p.obb,
        object: lod,
        uniforms,
        damage: 0,
        baseY: p.y,
        osc: [new Oscillator(T, p.spec.zeta), new Oscillator(T, p.spec.zeta)],
      });
    }
  }

  quake(pga = 0.35): void {
    this.quakeT = 0;
    this.pga = pga;
  }

  update(dt: number, wind = 0, windDir = new THREE.Vector2(1, 0)): void {
    if (this.quakeT > 16) return;
    this.acc += Math.min(dt, 0.1);
    const step = 1 / 120;
    while (this.acc >= step) {
      this.acc -= step;
      this.quakeT += step;
      const ax = groundAccel(this.quakeT, this.pga), az = groundAccel(this.quakeT - 0.4, this.pga * 0.7);
      for (const h of this.houses) {
        const aw = wind > 0 ? Physics.wind(h, wind).F / h.mass : 0;
        const ux = h.osc[0].step(ax - aw * windDir.x, step);
        const uz = h.osc[1].step(az - aw * windDir.y, step);
        const drift = Math.hypot(ux, uz) / (0.7 * h.h);
        h.damage = Math.max(h.damage, Physics.damage(drift, h.spec.ductility));
      }
    }
    for (const h of this.houses) {
      h.uniforms.uSway.value.set(h.osc[0].u * 3, h.osc[1].u * 3);
      h.uniforms.uDamage.value = h.damage;
    }
  }

  collide(pos: THREE.Vector3, r = 0.4): void {
    for (const h of this.houses) {
      const o = h.obb, dx = pos.x - o.x, dz = pos.z - o.z;
      if (pos.y > h.baseY + h.h || h.spec.id === 'blocks') continue;
      const c = Math.cos(o.yaw), s = Math.sin(o.yaw);
      const lx = dx * c - dz * s, lz = dx * s + dz * c;
      const px = o.hw + r - Math.abs(lx), pz = o.hd + r - Math.abs(lz);
      if (px <= 0 || pz <= 0) continue;
      const mx = px < pz ? px * (Math.sign(lx) || 1) : 0;
      const mz = px < pz ? 0 : pz * (Math.sign(lz) || 1);
      pos.x += mx * c + mz * s;
      pos.z += -mx * s + mz * c;
    }
  }
}

export function setupRender(renderer: THREE.WebGLRenderer, scene: THREE.Scene) {
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  const sky = new Sky();
  sky.scale.setScalar(5000);
  sky.material.uniforms.turbidity.value = 3;
  sky.material.uniforms.rayleigh.value = 1.5;
  const sun = new THREE.DirectionalLight(0xfff0dd, 3);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.normalBias = 0.05;
  Object.assign(sun.shadow.camera, { left: -150, right: 150, top: 150, bottom: -150, far: 900 });
  const hemi = new THREE.HemisphereLight(0xbfd8ff, 0x4a3f30, 0.5);
  scene.add(sky, sun, hemi);
  scene.fog = new THREE.FogExp2(0xaebfd0, 0.0018);
  const pmrem = new THREE.PMREMGenerator(renderer);
  let env: THREE.WebGLRenderTarget | null = null;

  function setTime(hour: number) {
    const elev = Math.sin(((hour - 6) / 12) * Math.PI);
    const phi = Math.PI / 2 - elev * 1.2, theta = ((hour - 12) / 12) * Math.PI;
    const dir = new THREE.Vector3().setFromSphericalCoords(1, phi, theta);
    sky.material.uniforms.sunPosition.value.copy(dir);
    sun.position.copy(dir).multiplyScalar(400);
    const day = THREE.MathUtils.smoothstep(elev, -0.1, 0.3);
    sun.intensity = 3 * day;
    hemi.intensity = 0.55;
    WEATHER.uNight.value = 1 - day;
    renderer.toneMappingExposure = 0.65 - 0.15 * day;
    const envScene = new THREE.Scene();
    const envSky = new Sky();
    envSky.scale.setScalar(1000);
    envSky.material.uniforms.sunPosition.value.copy(dir);
    envSky.material.uniforms.turbidity.value = 3;
    envSky.material.uniforms.rayleigh.value = 1.5;
    envScene.add(envSky);
    env?.dispose();
    env = pmrem.fromScene(envScene);
    scene.environment = env.texture;
  }
  setTime(15);
  return { sun, setTime };
}

export const demoTerrain: Terrain = {
  waterLevel: -3,
  height(x, z) {
    const hills = THREE.MathUtils.smoothstep(Math.hypot(x, z), 150, 260);
    return hills * (9 * Math.sin(x * 0.025) * Math.cos(z * 0.021) + 6) + 0.3 * Math.sin(x * 0.05 + z * 0.04);
  },
  zone(x, z) {
    if (Math.hypot(x, z) > 180) return 'hills';
    if (x >= 0) return z >= 0 ? 'city' : 'suburb';
    return z >= 0 ? 'village' : 'market';
  },
  nearestRoad(x, z) {
    const g = x >= 0 && z >= 0 ? 140 : 70;
    const rx = Math.round(x / g) * g, rz = Math.round(z / g) * g;
    return Math.abs(x - rx) < Math.abs(z - rz) ? { x: rx, z } : { x, z: rz };
  },
};

export async function runDemo(container: HTMLElement, base = '/') {
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.setSize(innerWidth, innerHeight);
  container.appendChild(renderer.domElement);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(55, innerWidth / innerHeight, 0.5, 8000);
  const { setTime } = setupRender(renderer, scene);

  const ground = new THREE.PlaneGeometry(600, 600, 120, 120).rotateX(-Math.PI / 2);
  const pos = ground.attributes.position;
  const colors: number[] = [];
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), z = pos.getZ(i);
    pos.setY(i, demoTerrain.height(x, z));
    const r = demoTerrain.nearestRoad(x, z);
    const c = new THREE.Color(Math.hypot(r.x - x, r.z - z) < 3.5 ? 0x3b3b3d : 0x56703a);
    colors.push(c.r, c.g, c.b);
  }
  ground.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  ground.computeVertexNormals();
  const gm = new THREE.Mesh(ground, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1 }));
  gm.receiveShadow = true;
  scene.add(gm);

  const world = new HouseWorld(scene, demoTerrain, await loadTemplates(base));

  let yaw = 0.6, pitch = 0.5, dist = 220, hour = 15;
  const el = renderer.domElement;
  el.addEventListener('pointermove', (e) => {
    if (!(e.buttons & 1)) return;
    yaw -= e.movementX * 0.005;
    pitch = THREE.MathUtils.clamp(pitch + e.movementY * 0.005, 0.08, 1.4);
  });
  el.addEventListener('wheel', (e) => {
    dist = THREE.MathUtils.clamp(dist * (1 + e.deltaY * 0.001), 20, 600);
  });
  addEventListener('keydown', (e) => {
    const k = e.key.toLowerCase();
    if (k === 'q') world.quake(0.8);
    if (k === 'n') setTime((hour = hour === 15 ? 21 : 15));
    if (k === 's') WEATHER.uSnow.value = 1 - WEATHER.uSnow.value;
    if (k === 'r') WEATHER.uWet.value = 1 - WEATHER.uWet.value;
  });
  addEventListener('resize', () => {
    camera.aspect = innerWidth / innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(innerWidth, innerHeight);
  });

  const clock = new THREE.Clock();
  renderer.setAnimationLoop(() => {
    world.update(clock.getDelta(), 8);
    camera.position.setFromSphericalCoords(dist, Math.PI / 2 - pitch, yaw);
    camera.lookAt(0, 4, 0);
    renderer.render(scene, camera);
  });
  return world;
}
