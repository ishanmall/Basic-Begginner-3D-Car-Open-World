import React, { Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { Environment, Lightformer, useAnimations, useGLTF, useProgress } from '@react-three/drei';
import { Sky } from './sky';
import { Water } from './water';
import { HouseWorld, loadTemplates, WEATHER as HOUSE_WEATHER } from './house';

const IS_MOBILE =
  typeof window !== 'undefined' &&
  (window.matchMedia?.('(pointer: coarse)').matches || navigator.maxTouchPoints > 0 || window.innerWidth < 900);

const G = 9.81;
const WATER_Y = -1.6;
const GRID = 72;
const ROAD_HALF = 7;
const HALF = 360;
const EDGE = HALF + 7;
const SHORE = HALF + 26;
const LINES = Array.from({ length: 11 }, (_, i) => (i - 5) * GRID);

const snap = (v) => THREE.MathUtils.clamp(Math.round(v / GRID), -5, 5) * GRID;
const onRoad = (x, z, pad) =>
  (Math.abs(x - snap(x)) < ROAD_HALF + pad && Math.abs(z) < EDGE) ||
  (Math.abs(z - snap(z)) < ROAD_HALF + pad && Math.abs(x) < EDGE);
const landHeight = (x, z = 0) => -Math.max(0, Math.max(Math.abs(x), Math.abs(z)) - SHORE) * 0.1;
const groundAt = (x, z) => landHeight(x, z);

const HOUSE_TERRAIN = {
  waterLevel: WATER_Y,
  height: (x, z) => (Math.max(Math.abs(x), Math.abs(z)) > HALF + 20 || onRoad(x, z, 3) ? WATER_Y - 2 : 0.05),
  zone: (x, z) => (x < -216 ? 'city' : x > 216 ? 'hills' : z < -72 ? 'suburb' : z < 0 ? 'market' : 'village'),
  nearestRoad: (x, z) =>
    Math.abs(x - snap(x)) <= Math.abs(z - snap(z)) || x < -EDGE ? { x: snap(x), z } : { x, z: snap(z) },
};

const PROP_STEP = IS_MOBILE ? 36 : 24;
const TREES = [];
const LAMPS = [];
const CONES = [];
for (const road of LINES) {
  for (let t = 9 - HALF; t <= HALF - 9; t += PROP_STEP) {
    if (Math.abs(t - snap(t)) < 14) continue;
    TREES.push({ x: t, z: road + 9, rot: t }, { x: t + 6, z: road - 9, rot: -t });
    LAMPS.push({ x: road - 8.4, z: t, rot: 0 }, { x: road + 8.4, z: t, rot: Math.PI });
  }
}
for (let i = 0; i < 8; i++) {
  CONES.push({ x: -5.5, z: 20 + i * 5 }, { x: 77.5 + (i % 2) * 2, z: -110 + i * 5 });
}
const BENCHES = [
  [9.3, -24],
  [9.3, 24],
  [-9.3, 96],
  [81.3, 40],
  [-62.7, -40],
  [156, 20],
  [156, -60],
].map(([x, z]) => ({ x, z, rot: 0 }));
const STOPS = [
  [-9.6, 36],
  [62.4, -36],
  [-81.6, -100],
  [153.8, 96],
].map(([x, z]) => ({ x, z, rot: Math.PI / 2 }));
const BOARDS = [
  [14, -58],
  [-58, 14],
  [86, 58],
  [-130, -58],
  [160, -110],
].map(([x, z]) => ({ x, z, rot: -Math.PI / 4 }));

const SOLIDS = [
  ...TREES.map((p) => ({ ...p, r: 0.5 })),
  ...LAMPS.map((p) => ({ ...p, r: 0.3 })),
  ...BENCHES.map((p) => ({ ...p, r: 1.0 })),
  ...STOPS.map((p) => ({ ...p, r: 1.6 })),
  ...BOARDS.map((p) => ({ ...p, r: 1.2 })),
];

const CELL = 12;
const solidMap = new Map();
for (const o of SOLIDS) {
  const key = Math.floor(o.x / CELL) + ',' + Math.floor(o.z / CELL);
  if (!solidMap.has(key)) solidMap.set(key, []);
  solidMap.get(key).push(o);
}
function nearby(x, z) {
  const out = [];
  const cx = Math.floor(x / CELL);
  const cz = Math.floor(z / CELL);
  for (let i = -1; i <= 1; i++) {
    for (let j = -1; j <= 1; j++) {
      const cell = solidMap.get(`${cx + i},${cz + j}`);
      if (cell) out.push(...cell);
    }
  }
  return out;
}

const CHECKPOINTS = [
  [0, -72],
  [-72, 72],
  [144, 0],
  [72, -144],
  [-144, 0],
  [0, 144],
  [72, 72],
].map(([x, z]) => [x * 2, z * 2]);

const FX = {
  uTime: { value: 0 },
  uWind: { value: 3 },
  uWet: { value: 0 },
  uSnow: { value: 0 },
  uNight: { value: 0 },
};

class GameAudio {
  constructor() {
    this.ctx = null;
    this.osc1 = null;
    this.osc2 = null;
    this.engineGain = null;
    this.screechGain = null;
    this.enabled = false;
  }

  init() {
    if (this.ctx) return;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    this.ctx = new AudioCtx();

    this.engineGain = this.ctx.createGain();
    this.engineGain.gain.value = 0;
    this.engineGain.connect(this.ctx.destination);

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 340;
    filter.connect(this.engineGain);

    this.osc1 = this.ctx.createOscillator();
    this.osc1.type = 'sawtooth';
    this.osc1.frequency.value = 65;

    this.osc2 = this.ctx.createOscillator();
    this.osc2.type = 'triangle';
    this.osc2.frequency.value = 130;

    this.osc1.connect(filter);
    this.osc2.connect(filter);
    this.osc1.start();
    this.osc2.start();

    const bufSize = this.ctx.sampleRate;
    const buffer = this.ctx.createBuffer(1, bufSize, this.ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < bufSize; i++) data[i] = Math.random() * 2 - 1;

    const noise = this.ctx.createBufferSource();
    noise.buffer = buffer;
    noise.loop = true;

    const bandpass = this.ctx.createBiquadFilter();
    bandpass.type = 'bandpass';
    bandpass.frequency.value = 1450;
    bandpass.Q.value = 7;

    this.screechGain = this.ctx.createGain();
    this.screechGain.gain.value = 0;

    noise.connect(bandpass);
    bandpass.connect(this.screechGain);
    this.screechGain.connect(this.ctx.destination);
    noise.start();
  }

  setEnabled(flag) {
    this.enabled = flag;
    if (flag) {
      this.init();
      if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
    }
    if (this.ctx && this.engineGain && this.screechGain) {
      this.engineGain.gain.setTargetAtTime(flag ? 0.042 : 0, this.ctx.currentTime, 0.08);
      if (!flag) this.screechGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.05);
    }
  }

  update(kmh, boosting, drifting) {
    if (!this.enabled || !this.ctx || !this.osc1 || !this.osc2) return;
    const gearBand = (kmh % 48) / 48;
    const freq = 58 + gearBand * 120 + (kmh / 320) * 70 + (boosting ? 34 : 0);
    this.osc1.frequency.setTargetAtTime(freq, this.ctx.currentTime, 0.04);
    this.osc2.frequency.setTargetAtTime(freq * 1.5, this.ctx.currentTime, 0.04);
    this.screechGain.gain.setTargetAtTime(drifting && kmh > 30 ? 0.022 : 0, this.ctx.currentTime, 0.06);
  }

  playTone(freqA, freqB, duration = 0.24, gainVal = 0.07) {
    if (!this.enabled) return;
    this.init();
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const o = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    o.type = 'triangle';
    o.frequency.setValueAtTime(freqA, now);
    o.frequency.exponentialRampToValueAtTime(freqB, now + duration);
    g.gain.setValueAtTime(0.001, now);
    g.gain.exponentialRampToValueAtTime(gainVal, now + 0.02);
    g.gain.exponentialRampToValueAtTime(0.001, now + duration);
    o.connect(g);
    g.connect(this.ctx.destination);
    o.start(now);
    o.stop(now + duration + 0.02);
  }

  playHorn() {
    if (!this.enabled) return;
    this.init();
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    [392, 493.88].forEach((f) => {
      const o = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      o.type = 'sawtooth';
      o.frequency.value = f;
      g.gain.setValueAtTime(0.001, now);
      g.gain.exponentialRampToValueAtTime(0.045, now + 0.03);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.34);
      o.connect(g);
      g.connect(this.ctx.destination);
      o.start(now);
      o.stop(now + 0.36);
    });
  }
}

const audio = new GameAudio();

function groundMaterial() {
  const m = new THREE.MeshStandardMaterial({ roughness: 0.92, metalness: 0.04 });
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, FX);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vW;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvW = (modelMatrix * vec4(position, 1.0)).xyz;');
    sh.fragmentShader = sh.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform float uTime, uWet, uSnow, uNight;
varying vec3 vW;
float hs(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float ns(vec2 p){
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hs(i), hs(i + vec2(1.0, 0.0)), f.x), mix(hs(i + vec2(0.0, 1.0)), hs(i + 1.0), f.x), f.y);
}`
      )
      .replace(
        '#include <color_fragment>',
        `vec2 p = vW.xz;
vec2 d = abs(p - clamp(floor(p / 72.0 + 0.5), -5.0, 5.0) * 72.0);
float ns_ = step(abs(p.y), 367.0), ew = step(abs(p.x), 367.0);
float rx = ns_ * step(d.x, 7.0), rz = ew * step(d.y, 7.0);
float road = max(rx, rz);
float walk = max(ns_ * step(d.x, 10.0), ew * step(d.y, 10.0)) * (1.0 - road);
float nLow = ns(p * 0.16);
float grain = ns(p * 2.4) * 0.45 + nLow * 0.55;
vec3 col = vec3(0.07, 0.17, 0.05) * (0.72 + 0.55 * grain);
if (p.x < -223.0) col = vec3(0.19, 0.2, 0.22) * (0.8 + 0.4 * grain);
if (max(abs(p.x), abs(p.y)) > 372.0) {
  float shoreWet = smoothstep(0.5, -1.6, vW.y);
  col = mix(vec3(0.62, 0.46, 0.26), vec3(0.24, 0.17, 0.09), shoreWet) * (0.86 + 0.28 * grain);
}
col = mix(col, vec3(0.42, 0.39, 0.37) * (1.0 - 0.22 * step(0.94, fract(p.x / 2.0)) - 0.22 * step(0.94, fract(p.y / 2.0))), walk);
col = mix(col, vec3(0.028, 0.03, 0.038) * (0.72 + 0.55 * grain), road);
float single_ = road * (1.0 - rx * rz);
float along = mix(p.x, p.y, rx), across = mix(d.y, d.x, rx);
col = mix(col, vec3(0.84, 0.58, 0.06), single_ * step(across, 0.14) * step(0.45, fract(along / 6.0)));
col = mix(col, vec3(0.78), single_ * step(abs(across - 6.4), 0.09));
float cross_ = mix(d.x, d.y, rx);
col = mix(col, vec3(0.78), single_ * step(8.0, cross_) * step(cross_, 11.0) * step(0.5, fract(across / 1.4)));
float puddle = uWet * road * smoothstep(0.45, 0.7, nLow);
float shoreGloss = smoothstep(0.3, -1.6, vW.y) * step(372.0, max(abs(p.x), abs(p.y)));
col *= 1.0 - 0.38 * uWet;
float snowMask = uSnow * smoothstep(0.15, 0.62, nLow + 0.25 - 0.32 * road) * step(-0.6, vW.y);
col = mix(col, vec3(0.82, 0.86, 0.92), snowMask);
diffuseColor.rgb = col;`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
roughnessFactor = mix(roughnessFactor, 0.32, uWet * road);
roughnessFactor = mix(roughnessFactor, 0.04, max(puddle, shoreGloss * 0.85));
roughnessFactor = mix(roughnessFactor, 0.95, snowMask);`
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
float lz = abs(p.y - (floor((p.y + 12.0) / 24.0 + 0.5) * 24.0 - 12.0));
float lampDist2 = (d.x - 8.4) * (d.x - 8.4) + lz * lz;
float lampPool = exp(-lampDist2 / 30.0) * ns_ * step(14.0, d.y) * step(abs(p.y), 360.0);
totalEmissiveRadiance += vec3(1.0, 0.72, 0.34) * uNight * lampPool * (0.36 + 0.55 * puddle);
totalEmissiveRadiance += vec3(1.0, 0.04, 0.32) * uNight * step(7.0, d.x) * step(d.x, 7.22) * ns_ * (1.0 - rz) * 2.0;`
      );
  };
  m.customProgramCacheKey = () => 'city-ground-fast-v4';
  return m;
}

function Ground() {
  const geo = useMemo(() => {
    const segs = IS_MOBILE ? 64 : 110;
    const g = new THREE.PlaneGeometry(1100, 1100, segs, segs).rotateX(-Math.PI / 2);
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) p.setY(i, landHeight(p.getX(i), p.getZ(i)));
    g.computeVertexNormals();
    return g;
  }, []);
  const mat = useMemo(groundMaterial, []);

  useEffect(() => () => {
    geo.dispose();
    mat.dispose();
  }, [geo, mat]);

  return <mesh geometry={geo} material={mat} receiveShadow={!IS_MOBILE} />;
}

function fitMatrix(scene, size, by) {
  scene.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(scene);
  const s = box.getSize(new THREE.Vector3());
  const c = box.getCenter(new THREE.Vector3());
  const ref = by === 'height' ? s.y : Math.max(s.x, s.y, s.z);
  const k = size / Math.max(ref, 1e-4);
  return new THREE.Matrix4()
    .makeScale(k, k, k)
    .multiply(new THREE.Matrix4().makeTranslation(-c.x, -box.min.y, -c.z));
}

function Fitted({ url, size, by }) {
  const { scene } = useGLTF(url);
  const obj = useMemo(() => {
    const g = new THREE.Group();
    g.applyMatrix4(fitMatrix(scene, size, by));
    g.add(scene.clone(true));
    return g;
  }, [scene, size, by]);
  return <primitive object={obj} />;
}

const dummy = new THREE.Object3D();
const scratchMat = new THREE.Matrix4();

function placeMatrix(p) {
  dummy.position.set(p.x, p.y ?? 0, p.z);
  dummy.rotation.set(p.rx ?? 0, p.rot ?? 0, p.rz ?? 0);
  dummy.scale.set(1, 1, 1);
  dummy.updateMatrix();
  return dummy.matrix;
}

function InstancedChunk({ url, items, size, by = 'height', sway = false, live = false, castShadow = false }) {
  const { scene } = useGLTF(url);
  const parts = useMemo(() => {
    const fit = fitMatrix(scene, size, by);
    const out = [];
    const prepMat = (mat) => {
      if (!sway || IS_MOBILE || !mat) return mat;
      const cloned = mat.clone();
      cloned.onBeforeCompile = (sh) => {
        Object.assign(sh.uniforms, FX);
        sh.vertexShader =
          'uniform float uTime, uWind;\n' +
          sh.vertexShader.replace(
            '#include <project_vertex>',
            `vec4 wp = instanceMatrix * vec4(transformed, 1.0);
float hh = max(wp.y - 1.8, 0.0);
wp.x += sin(uTime * 1.7 + wp.z * 0.4 + wp.x * 0.1) * hh * hh * uWind * 0.0008;
wp.z += cos(uTime * 1.3 + wp.x * 0.4) * hh * hh * uWind * 0.0005;
vec4 mvPosition = modelViewMatrix * wp;
gl_Position = projectionMatrix * mvPosition;`
          );
      };
      cloned.customProgramCacheKey = () => 'sway-v2';
      return cloned;
    };
    scene.traverse((o) => {
      if (!o.isMesh) return;
      const material = Array.isArray(o.material) ? o.material.map(prepMat) : prepMat(o.material);
      out.push({ geometry: o.geometry, material, local: fit.clone().multiply(o.matrixWorld) });
    });
    return out;
  }, [scene, size, by, sway]);

  const refs = useRef([]);
  const write = useCallback(() => {
    for (let j = 0; j < parts.length; j++) {
      const mesh = refs.current[j];
      if (!mesh) continue;
      const local = parts[j].local;
      for (let i = 0; i < items.length; i++) {
        scratchMat.multiplyMatrices(placeMatrix(items[i]), local);
        mesh.setMatrixAt(i, scratchMat);
      }
      mesh.instanceMatrix.needsUpdate = true;
    }
  }, [parts, items]);

  useLayoutEffect(() => {
    write();
    refs.current.forEach((m) => m?.computeBoundingSphere());
  }, [write]);

  useFrame(() => {
    if (live) write();
  });

  return parts.map((p, j) => (
    <instancedMesh
      key={j}
      ref={(el) => {
        refs.current[j] = el;
      }}
      args={[p.geometry, p.material, items.length]}
      frustumCulled={!live}
      castShadow={!IS_MOBILE && castShadow}
      receiveShadow={!IS_MOBILE}
    />
  ));
}

function Instanced(props) {
  const groups = useMemo(() => {
    if (props.live) return [props.items];
    const cells = new Map();
    for (const p of props.items) {
      const key = Math.floor(p.x / 180) + ',' + Math.floor(p.z / 180);
      if (!cells.has(key)) cells.set(key, []);
      cells.get(key).push(p);
    }
    return [...cells.values()];
  }, [props.items, props.live]);

  return groups.map((items, i) => <InstancedChunk key={i} {...props} items={items} />);
}

function LampGlows() {
  const ref = useRef();
  const geo = useMemo(() => new THREE.SphereGeometry(0.24, 6, 6), []);
  const mat = useMemo(
    () =>
      new THREE.MeshBasicMaterial({
        color: new THREE.Color('#ffd480'),
        transparent: true,
        opacity: 0,
        depthWrite: false,
      }),
    []
  );

  useLayoutEffect(() => {
    const mesh = ref.current;
    if (!mesh) return;
    for (let i = 0; i < LAMPS.length; i++) {
      const l = LAMPS[i];
      dummy.position.set(l.x, 5.45, l.z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingSphere();
  }, []);

  useEffect(() => () => {
    geo.dispose();
    mat.dispose();
  }, [geo, mat]);

  useFrame(() => {
    mat.opacity = FX.uNight.value * 0.92;
    if (ref.current) ref.current.visible = FX.uNight.value > 0.02;
  });

  return <instancedMesh ref={ref} args={[geo, mat, LAMPS.length]} />;
}

function Environmental({ hour, weather, quake, worldRef, waterRef, car, onError }) {
  const { gl, scene, camera } = useThree();
  const sys = useRef({});
  const windDir = useMemo(() => new THREE.Vector2(1, 0.35).normalize(), []);

  useEffect(() => {
    let dead = false;
    const water = new Water(gl, {
      windSpeed: 6.5,
      windAngle: 0.6,
      choppiness: 0.72,
      depth: 45,
      radius: IS_MOBILE ? 1800 : 3000,
      rippleSize: 1000,
    });
    water.position.y = WATER_Y;
    scene.add(water);
    waterRef.current = water;

    const sky = new Sky(scene, {
      sunUrl: '/sun.glb?v=4',
      moonUrl: '/moon.glb?v=4',
      hour,
      weather,
      dayLength: 1200,
      latitude: 25.3,
      cloudSteps: IS_MOBILE ? 0 : 12,
      maxDrops: IS_MOBILE ? 1200 : 3500,
    });
    sky.connectWater(water);
    sky.onThunder = (delay) => {
      setTimeout(() => {
        if (!dead) audio.playTone(92, 34, 0.55, 0.08);
      }, Math.min(delay * 1000, 3500));
    };
    sky.ready.catch((e) => !dead && onError(`sun/moon: ${e.message}`));

    const houses = new THREE.Group();
    scene.add(houses);
    loadTemplates('/')
      .then((t) => {
        if (!dead && t.length) worldRef.current = new HouseWorld(houses, HOUSE_TERRAIN, t, 7, 750, IS_MOBILE);
      })
      .catch((e) => !dead && onError(`houses: ${e.message}`));

    sys.current = { sky, water };
    return () => {
      dead = true;
      sys.current = {};
      worldRef.current = null;
      waterRef.current = null;
      sky.dispose();
      water.dispose();
      houses.traverse((o) => {
        if (o.isMesh) {
          o.geometry?.dispose();
          if (Array.isArray(o.material)) o.material.forEach((m) => m?.dispose());
          else o.material?.dispose();
        }
      });
      scene.remove(water, houses);
    };
  }, [gl, scene, worldRef, waterRef, onError]);

  useEffect(() => {
    sys.current.sky?.setTime(hour);
  }, [hour]);

  useEffect(() => {
    sys.current.sky?.setWeather(weather, 6);
  }, [weather]);

  useEffect(() => {
    if (quake) {
      worldRef.current?.quake(0.7);
      audio.playTone(85, 32, 0.6, 0.09);
    }
  }, [quake, worldRef]);

  useFrame((_, raw) => {
    const dt = Math.min(raw, 0.05);
    const { sky, water } = sys.current;
    if (!sky || !water) return;
    sky.update(dt, camera);
    water.update(dt, camera);
    FX.uTime.value += dt;
    FX.uWind.value = sky.state.wind;
    FX.uWet.value = HOUSE_WEATHER.uWet.value = sky.wetness;
    FX.uSnow.value = HOUSE_WEATHER.uSnow.value = sky.snowCover;
    FX.uNight.value = HOUSE_WEATHER.uNight.value = 1 - THREE.MathUtils.smoothstep(sky.sunDirection.y, -0.1, 0.25);
    worldRef.current?.update(dt, sky.state.wind, windDir);

    const c = car.current;
    if (c.inWater && Math.hypot(c.u, c.v) > 1.5) {
      water.addDrop(c.x, c.z, 3.2, -0.14);
    }
  });

  return null;
}

const CAR = {
  m: 1575,
  Iz: 2200,
  a: 1.2,
  b: 1.45,
  track: 1.8,
  h: 0.45,
  power: 515e3,
  maxDrive: 14500,
  brake: 17500,
  wheelR: 0.35,
};

const pacejka = (slip, D, B = 10, C = 1.35, E = 0.2) =>
  -D * Math.sin(C * Math.atan(B * slip - E * (B * slip - Math.atan(B * slip))));

const newCar = () => ({
  x: 3.5,
  y: 0,
  z: -90,
  h: 0,
  u: 0,
  v: 0,
  r: 0,
  vy: 0,
  steer: 0,
  steerL: 0,
  steerR: 0,
  ax: 0,
  ay: 0,
  pitch: 0,
  pitchV: 0,
  roll: 0,
  rollV: 0,
  air: false,
  airTime: 0,
  inWater: false,
  drift: 0,
  drifting: false,
  nitro: 100,
  boosting: false,
  braking: false,
});

function impulse(s, nx, nz, e = 0.3) {
  const sn = Math.sin(s.h);
  const cs = Math.cos(s.h);
  let wx = s.u * sn + s.v * cs;
  let wz = s.u * cs - s.v * sn;
  const vn = wx * nx + wz * nz;
  if (vn >= 0) return;
  if (-vn > 7) audio.playTone(130, 52, 0.14, 0.06);
  wx -= (1 + e) * vn * nx;
  wz -= (1 + e) * vn * nz;
  s.u = (wx * sn + wz * cs) * 0.92;
  s.v = (wx * cs - wz * sn) * 0.92;
  s.r *= 0.5;
}

function stepCar(s, k, dt, water) {
  const L = CAR.a + CAR.b;
  const wet = FX.uWet.value;
  const snow = FX.uSnow.value;
  const mu = THREE.MathUtils.lerp(1.3 - 0.45 * wet, 0.45, snow) * (onRoad(s.x, s.z, 3) ? 1 : 0.75);
  const speed = Math.abs(s.u);

  const wantsBoost = Boolean(k.boost && k.up && s.nitro > 1);
  s.boosting = wantsBoost;
  if (wantsBoost) s.nitro = Math.max(0, s.nitro - 26 * dt);
  else s.nitro = Math.min(100, s.nitro + (s.drifting ? 16 : 6.5) * dt);

  const maxSteer = 0.55 / (1 + speed / 28);
  const targetSteer = ((k.left ? 1 : 0) - (k.right ? 1 : 0)) * maxSteer;
  s.steer += (targetSteer - s.steer) * Math.min(1, dt * 8);

  if (Math.abs(s.steer) > 1e-4) {
    const turnR = L / Math.tan(Math.abs(s.steer));
    const inner = Math.atan2(L, Math.max(turnR - CAR.track * 0.5, 0.6));
    const outer = Math.atan2(L, turnR + CAR.track * 0.5);
    const sign = Math.sign(s.steer);
    s.steerL = sign > 0 ? inner : -outer;
    s.steerR = sign > 0 ? outer : -inner;
  } else {
    s.steerL = 0;
    s.steerR = 0;
  }

  let Fx = 0;
  s.braking = Boolean(k.down && s.u > 0.5);
  if (k.up) {
    Fx =
      s.u < -0.5
        ? CAR.brake
        : Math.min(CAR.maxDrive * (wantsBoost ? 1.25 : 1), (CAR.power * (wantsBoost ? 1.45 : 1)) / Math.max(speed, 1));
  }
  if (k.down) {
    Fx = s.u > 0.5 ? -CAR.brake : s.u > -14 ? -6500 : 0;
  }

  const down = 0.5 * 1.225 * 1.15 * s.u * s.u;
  const Fzf = Math.max(0, (CAR.m * (G * CAR.b - s.ax * CAR.h)) / L + down * 0.45);
  const Fzr = Math.max(0, (CAR.m * (G * CAR.a + s.ax * CAR.h)) / L + down * 0.55);
  const maxGrip = mu * (Fzf + Fzr);
  Fx = THREE.MathUtils.clamp(Fx, -maxGrip, maxGrip * (k.up && s.u >= 0 ? 0.78 : 1));

  const sn = Math.sin(s.h);
  const cs = Math.cos(s.h);

  if (!s.air) {
    const drag =
      0.5 * 1.225 * 0.35 * 2.1 * s.u * speed + (speed > 0.1 ? Math.sign(s.u) * 0.013 * CAR.m * G : 0);
    const slope = (groundAt(s.x + sn, s.z + cs) - groundAt(s.x - sn, s.z - cs)) / 2;
    const gs = Math.abs(slope) < 0.5 ? (G * slope) / Math.hypot(1, slope) : 0;
    let du = (Fx - drag) / CAR.m - gs;

    if (speed < 4) {
      s.r = (s.u * Math.tan(s.steer)) / L;
      s.v *= Math.exp(-10 * dt);
      s.drift = 0;
      s.ay = s.u * s.r;
    } else {
      const dir = Math.sign(s.u);
      const af = Math.atan2(s.v + CAR.a * s.r, speed) - s.steer * dir;
      const ar = Math.atan2(s.v - CAR.b * s.r, speed);
      const circle = Math.max(0.55, Math.sqrt(Math.max(0, 1 - (Fx / Math.max(maxGrip, 1)) ** 2)));
      const Ff = pacejka(af, mu * Fzf);
      const Fr = pacejka(ar, mu * Fzr * circle * (k.drift ? 0.4 : 1.08));
      du += s.v * s.r - (Ff * Math.sin(s.steer)) / CAR.m;
      const dv = (Ff * Math.cos(s.steer) + Fr) / CAR.m - s.u * s.r;
      s.v += dv * dt;
      s.r += ((CAR.a * Ff * Math.cos(s.steer) - CAR.b * Fr) / CAR.Iz) * dt;
      s.drift = Math.abs(ar);
      s.ay = dv + s.u * s.r;
    }

    if (k.drift) du -= Math.sign(s.u) * Math.min(speed, 3.2);
    s.ax += ((Fx - drag) / CAR.m - s.ax) * Math.min(1, dt * 8);
    s.u += du * dt;
    if (!k.up && !k.down && Math.abs(s.u) < 0.3) s.u = 0;
  }

  s.drifting = !s.air && !s.inWater && s.drift > 0.22 && speed > 10;
  s.h += s.r * dt;

  s.x += (s.u * Math.sin(s.h) + s.v * Math.cos(s.h)) * dt;
  s.z += (s.u * Math.cos(s.h) - s.v * Math.sin(s.h)) * dt;

  const g = groundAt(s.x, s.z);
  const wasAir = s.air;
  s.vy -= G * dt;
  const ny = s.y + s.vy * dt;
  if (ny <= g) {
    if (wasAir && s.vy < -3) s.pitchV += Math.min(0.6, -s.vy * 0.04);
    s.vy = THREE.MathUtils.clamp((g - s.y) / dt, -1, 14);
    s.y = g;
    s.air = false;
    s.airTime = 0;
  } else {
    s.y = ny;
    s.air = ny - g > 0.06;
    if (s.air) s.airTime += dt;
  }

  const waveY =
    Math.max(Math.abs(s.x), Math.abs(s.z)) > SHORE && water ? WATER_Y + water.getHeight(s.x, s.z) : WATER_Y;
  if (s.y < waveY) {
    const sub = THREE.MathUtils.clamp(waveY - s.y, 0, 1.4);
    const buoyA = (1000 * G * (sub * 4.2)) / CAR.m;
    s.vy += (buoyA - 4.5 * s.vy) * dt;
    s.y = Math.max(s.y + s.vy * dt, waveY - 0.65);
    const hydroDrag = Math.exp(-(1.2 + 0.08 * speed) * dt);
    s.u *= hydroDrag;
    s.v *= hydroDrag;
    s.inWater = true;
    s.air = false;
  } else {
    s.inWater = false;
  }

  const targetPitch = s.air ? THREE.MathUtils.clamp(-s.vy * 0.025, -0.24, 0.24) : -s.ax * 0.0038;
  const targetRoll = THREE.MathUtils.clamp(s.ay * 0.0055, -0.09, 0.09);
  s.pitchV += (42 * (targetPitch - s.pitch) - 9.5 * s.pitchV) * dt;
  s.pitch += s.pitchV * dt;
  s.rollV += (42 * (targetRoll - s.roll) - 9.5 * s.rollV) * dt;
  s.roll += s.rollV * dt;
}

const collideVec = new THREE.Vector3();

function collide(s, world) {
  for (const off of [1.3, -1.3]) {
    const ox = Math.sin(s.h) * off;
    const oz = Math.cos(s.h) * off;
    collideVec.set(s.x + ox, s.y, s.z + oz);
    const bx = collideVec.x;
    const bz = collideVec.z;

    world?.collide(collideVec, 1.1);

    const houses = world?.houses;
    if (houses) {
      for (let i = 0; i < houses.length; i++) {
        const h = houses[i];
        if (h.spec.id !== 'blocks') continue;
        const o = h.obb;
        const c = Math.cos(o.yaw);
        const n = Math.sin(o.yaw);
        const lx = (collideVec.x - o.x) * c - (collideVec.z - o.z) * n;
        const lz = (collideVec.x - o.x) * n + (collideVec.z - o.z) * c;
        const ex = o.hw + 1.1 - Math.abs(lx);
        const ez = o.hd + 1.1 - Math.abs(lz);
        if (ex <= 0 || ez <= 0) continue;
        const mx = ex < ez ? ex * (Math.sign(lx) || 1) : 0;
        const mz = ex < ez ? 0 : ez * (Math.sign(lz) || 1);
        collideVec.x += mx * c + mz * n;
        collideVec.z += -mx * n + mz * c;
      }
    }

    for (const o of nearby(collideVec.x, collideVec.z)) {
      const dx = collideVec.x - o.x;
      const dz = collideVec.z - o.z;
      const d = Math.hypot(dx, dz);
      const min = o.r + 1.1;
      if (d < min && d > 1e-4 && s.y < 2) {
        collideVec.x = o.x + (dx / d) * min;
        collideVec.z = o.z + (dz / d) * min;
      }
    }

    const dx = collideVec.x - bx;
    const dz = collideVec.z - bz;
    const len = Math.hypot(dx, dz);
    if (len > 1e-4) {
      s.x += dx;
      s.z += dz;
      impulse(s, dx / len, dz / len);
    }
  }
  s.x = THREE.MathUtils.clamp(s.x, -SHORE - 60, SHORE + 60);
  s.z = THREE.MathUtils.clamp(s.z, -SHORE - 60, SHORE + 60);
}

function FallbackCar() {
  return (
    <group>
      <mesh position={[0, 0.48, 0]} castShadow={!IS_MOBILE}>
        <boxGeometry args={[2.0, 0.56, 4.6]} />
        <meshStandardMaterial color="#f97316" metalness={0.55} roughness={0.25} />
      </mesh>
      <mesh position={[0, 0.88, -0.2]}>
        <boxGeometry args={[1.6, 0.42, 2.0]} />
        <meshStandardMaterial color="#0f172a" metalness={0.8} roughness={0.12} />
      </mesh>
      {[
        [0.95, 0.34, 1.35],
        [-0.95, 0.34, 1.35],
        [0.95, 0.34, -1.35],
        [-0.95, 0.34, -1.35],
      ].map(([x, y, z], i) => (
        <mesh key={i} position={[x, y, z]} rotation={[0, 0, Math.PI / 2]}>
          <cylinderGeometry args={[0.34, 0.34, 0.28, 12]} />
          <meshStandardMaterial color="#1e293b" roughness={0.8} />
        </mesh>
      ))}
    </group>
  );
}

function CarModel({ wheels }) {
  const { scene } = useGLTF('/car.glb?v=4');
  const model = useMemo(() => {
    const root = scene.clone(true);
    root.updateMatrixWorld(true);
    const hubs = [
      [0.9, 1.33, true, true],
      [-0.9, 1.33, true, false],
      [0.9, -1.36, false, true],
      [-0.9, -1.36, false, false],
    ].map(([x, z, front, left]) => {
      const g = new THREE.Group();
      g.position.set(x, 0.34, z);
      g.rotation.order = 'YXZ';
      g.userData.front = front;
      g.userData.left = left;
      root.add(g);
      g.updateMatrixWorld(true);
      return g;
    });
    const found = [];
    root.traverse((o) => {
      if (!o.isMesh) return;
      o.castShadow = !IS_MOBILE;
      o.receiveShadow = false;
      const b = new THREE.Box3().setFromObject(o);
      const hub = hubs.find(
        (h) =>
          Math.sign(h.position.x) * (b.min.x + b.max.x) > 1.1 &&
          b.min.y > -0.05 &&
          b.max.y < 0.75 &&
          Math.abs(b.min.z - h.position.z) < 0.4 &&
          Math.abs(b.max.z - h.position.z) < 0.4
      );
      if (hub) found.push([hub, o]);
    });
    found.forEach(([hub, mesh]) => hub.attach(mesh));
    wheels.current = hubs;
    return root;
  }, [scene, wheels]);
  return <primitive object={model} />;
}

function Player({ keys, car, worldRef, waterRef, view, neon, target, onCheckpoint, onHud, onError }) {
  const group = useRef();
  const body = useRef();
  const wheels = useRef([]);
  const head = useRef();
  const brakeLight = useRef();
  const flameRef = useRef();
  const cam = useMemo(() => new THREE.Vector3(), []);
  const look = useMemo(() => new THREE.Vector3(), []);
  const acc = useRef(0);
  const hudAt = useRef(0);
  const stepHz = IS_MOBILE ? 1 / 120 : 1 / 240;

  useFrame(({ camera, clock }, raw) => {
    const dt = Math.min(raw, 0.05);
    const s = car.current;
    acc.current += dt;
    while (acc.current >= stepHz) {
      stepCar(s, keys.current, stepHz, waterRef.current);
      acc.current -= stepHz;
    }
    collide(s, worldRef.current);

    group.current.position.set(s.x, s.y, s.z);
    group.current.rotation.y = s.h;
    body.current.rotation.x = s.pitch;
    body.current.rotation.z = s.roll;

    const spin = (s.u / CAR.wheelR) * dt;
    for (let i = 0; i < wheels.current.length; i++) {
      const w = wheels.current[i];
      w.rotation.x += spin;
      w.rotation.y = w.userData.front ? (w.userData.left ? s.steerL : s.steerR) : 0;
    }

    if (head.current) head.current.intensity = FX.uNight.value * 55;
    if (brakeLight.current) brakeLight.current.intensity = s.braking ? 12 : FX.uNight.value * 3.5;
    if (flameRef.current) {
      flameRef.current.visible = s.boosting;
      if (s.boosting) flameRef.current.scale.z = 0.75 + Math.random() * 0.65;
    }

    const fx = Math.sin(s.h);
    const fz = Math.cos(s.h);
    const [back, up, ahead] = view === 'Wide' ? [14, 6, 5] : view === 'Hood' ? [-0.3, 1.35, 20] : [8.5, 3, 7];
    if (view === 'Cinematic') {
      cam.set(
        s.x + Math.sin(clock.elapsedTime * 0.4) * 11,
        s.y + 3.5,
        s.z + Math.cos(clock.elapsedTime * 0.4) * 11
      );
    } else {
      cam.set(s.x - fx * back, s.y + up, s.z - fz * back);
    }
    camera.position.lerp(cam, view === 'Hood' ? 1 : 1 - Math.exp(-7 * dt));
    look.set(
      s.x + fx * (view === 'Cinematic' ? 0 : ahead),
      s.y + 1.1,
      s.z + fz * (view === 'Cinematic' ? 0 : ahead)
    );
    camera.lookAt(look);

    const kmh = Math.round(Math.hypot(s.u, s.v) * 3.6);
    const targetFov = (s.boosting ? 60 : 52) + Math.min(14, Math.abs(s.u) * 0.2);
    if (Math.abs(camera.fov - targetFov) > 0.25) {
      camera.fov = THREE.MathUtils.lerp(camera.fov, targetFov, Math.min(1, dt * 6));
      camera.updateProjectionMatrix();
    }

    audio.update(kmh, s.boosting, s.drifting);

    const [cx, cz] = CHECKPOINTS[target];
    if (Math.hypot(s.x - cx, s.z - cz) < 6.5) {
      s.nitro = Math.min(100, s.nitro + 35);
      audio.playTone(523.25, 1046.5, 0.26, 0.08);
      onCheckpoint();
    }

    if (clock.elapsedTime - hudAt.current > 0.1) {
      hudAt.current = clock.elapsedTime;
      onHud({
        kmh,
        gear: s.u < -0.5 ? 'R' : Math.min(7, 1 + Math.floor(kmh / 46)),
        nitro: Math.round(s.nitro),
        boosting: s.boosting,
        x: s.x,
        z: s.z,
        h: s.h,
      });
    }
  });

  return (
    <group ref={group}>
      <group ref={body}>
        <Safe name="/car.glb" onError={onError} fallback={<FallbackCar />}>
          <CarModel wheels={wheels} />
        </Safe>

        <pointLight ref={head} position={[0, 0.9, 4.2]} distance={34} intensity={0} color="#fff4d6" />
        <pointLight ref={brakeLight} position={[0, 0.72, -2.35]} distance={8} intensity={0} color="#ff1e42" />

        <group ref={flameRef} visible={false} position={[0, 0.4, -2.45]}>
          <mesh position={[-0.36, 0, -0.45]} rotation={[-Math.PI / 2, 0, 0]}>
            <coneGeometry args={[0.15, 1.05, 8]} />
            <meshBasicMaterial color="#00f0ff" transparent opacity={0.85} />
          </mesh>
          <mesh position={[0.36, 0, -0.45]} rotation={[-Math.PI / 2, 0, 0]}>
            <coneGeometry args={[0.15, 1.05, 8]} />
            <meshBasicMaterial color="#ff2a85" transparent opacity={0.85} />
          </mesh>
        </group>

        {neon && <pointLight position={[0, 0.2, 0]} intensity={6} distance={7.5} color="#ff2a85" />}
      </group>
    </group>
  );
}

const PARTICLE_COUNT = IS_MOBILE ? 60 : 120;

function CarParticles({ car }) {
  const ref = useRef();
  const geo = useMemo(() => new THREE.IcosahedronGeometry(0.28, 0), []);
  const mat = useMemo(
    () => new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.42, depthWrite: false }),
    []
  );
  const pool = useMemo(
    () =>
      Array.from({ length: PARTICLE_COUNT }, () => ({
        life: 0,
        max: 1,
        x: 0,
        y: -50,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
      })),
    []
  );
  const cursor = useRef(0);
  const col = useMemo(() => new THREE.Color(), []);

  useEffect(() => () => {
    geo.dispose();
    mat.dispose();
  }, [geo, mat]);

  useFrame((_, raw) => {
    const mesh = ref.current;
    if (!mesh) return;
    const dt = Math.min(raw, 0.05);
    const s = car.current;
    const emit = s.drifting || (s.inWater && Math.hypot(s.u, s.v) > 3) ? 2 : 0;

    for (let e = 0; e < emit; e++) {
      const idx = cursor.current;
      cursor.current = (idx + 1) % PARTICLE_COUNT;
      const p = pool[idx];
      const side = e === 0 ? 0.85 : -0.85;
      const sn = Math.sin(s.h);
      const cs = Math.cos(s.h);
      p.x = s.x - sn * 1.45 + cs * side;
      p.y = s.y + 0.18;
      p.z = s.z - cs * 1.45 - sn * side;
      p.vx = (Math.random() - 0.5) * 2.2;
      p.vy = s.inWater ? 2.4 + Math.random() * 2.2 : 0.7 + Math.random() * 0.9;
      p.vz = (Math.random() - 0.5) * 2.2;
      p.max = s.inWater ? 0.55 : 0.75;
      p.life = p.max;
      col.set(s.inWater ? '#bae6fd' : '#e2e8f0');
      mesh.setColorAt(idx, col);
    }

    for (let i = 0; i < PARTICLE_COUNT; i++) {
      const p = pool[i];
      if (p.life > 0) {
        p.life -= dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.z += p.vz * dt;
        p.vy -= (s.inWater ? 5.5 : 0.4) * dt;
        const t = 1 - Math.max(0, p.life) / p.max;
        const sc = (0.55 + t * 2.1) * Math.max(0, p.life / p.max);
        dummy.position.set(p.x, p.y, p.z);
        dummy.scale.setScalar(sc);
      } else {
        dummy.position.set(0, -100, 0);
        dummy.scale.setScalar(0.001);
      }
      dummy.rotation.set(0, 0, 0);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  });

  return <instancedMesh ref={ref} args={[geo, mat, PARTICLE_COUNT]} frustumCulled={false} />;
}

function Cones({ car }) {
  const cones = useMemo(
    () => CONES.map((c) => ({ ...c, y: 0, vx: 0, vy: 0, vz: 0, rx: 0, rz: 0, spin: 0 })),
    []
  );
  useFrame((_, raw) => {
    const dt = Math.min(raw, 0.05);
    const s = car.current;
    const wx = s.u * Math.sin(s.h) + s.v * Math.cos(s.h);
    const wz = s.u * Math.cos(s.h) - s.v * Math.sin(s.h);
    for (let i = 0; i < cones.length; i++) {
      const c = cones[i];
      const dx = c.x - s.x;
      const dz = c.z - s.z;
      const d = Math.hypot(dx, dz) || 1;
      const closing = (wx * dx + wz * dz) / d;
      if (d < 1.9 && c.y < 1 && s.y < 1.5 && closing > 0.5) {
        const j = (1.5 * closing * CAR.m) / (CAR.m + 4);
        c.vx = (dx / d) * j;
        c.vz = (dz / d) * j;
        c.vy = 2 + j * 0.2;
        c.spin = j * 0.6;
        audio.playTone(190, 95, 0.1, 0.05);
      }
      c.vy -= G * dt;
      c.x += c.vx * dt;
      c.z += c.vz * dt;
      c.y += c.vy * dt;
      if (c.y <= 0) {
        c.y = 0;
        c.vy = c.vy < -1.5 ? -c.vy * 0.35 : 0;
        const f = Math.exp(-4 * dt);
        c.vx *= f;
        c.vz *= f;
        c.spin *= f;
      }
      c.rx += c.spin * dt;
      c.rz += c.spin * 0.6 * dt;
    }
  });
  return <Instanced url="/cone.glb?v=4" items={cones} size={0.9} live />;
}

function Parrot({ car }) {
  const ref = useRef();
  const inner = useRef();
  const { scene, animations } = useGLTF('/parrot.glb?v=4');
  const fit = useMemo(() => fitMatrix(scene, 1.8), [scene]);
  const { actions, names } = useAnimations(animations, ref);

  useEffect(() => {
    actions[names.find((n) => /fly/i.test(n)) ?? names[0]]?.play();
  }, [actions, names]);

  useLayoutEffect(() => {
    fit.decompose(inner.current.position, inner.current.quaternion, inner.current.scale);
  }, [fit]);

  useFrame(({ clock }) => {
    const t = clock.elapsedTime * 0.5;
    const s = car.current;
    const R = 13;
    ref.current.position.set(s.x + Math.sin(t) * R, 8 + Math.sin(t * 2.4), s.z + Math.cos(t) * R);
    ref.current.rotation.set(0, t + Math.PI / 2, -Math.atan((R * 0.25) / G), 'YXZ');
  });

  return (
    <group ref={ref}>
      <group ref={inner}>
        <primitive object={scene} />
      </group>
    </group>
  );
}

function Airship() {
  const ref = useRef();
  useFrame(({ clock }) => {
    const t = clock.elapsedTime * 0.06;
    ref.current.position.set(Math.cos(t) * 300, 42 + Math.sin(clock.elapsedTime * 0.5) * 1.2, Math.sin(t) * 260);
    ref.current.rotation.y = Math.atan2(-Math.sin(t) * 300, Math.cos(t) * 260);
  });
  return (
    <group ref={ref}>
      <Fitted url="/airship.glb?v=4" size={24} />
    </group>
  );
}

function Drone({ car, phase }) {
  const ref = useRef();
  const vel = useMemo(() => new THREE.Vector3(), []);
  const acc = useMemo(() => new THREE.Vector3(), []);
  useFrame(({ clock }, raw) => {
    const dt = Math.min(raw, 0.05);
    const t = clock.elapsedTime + phase;
    const s = car.current;
    const p = ref.current.position;
    acc
      .set(s.x + Math.sin(t) * 9 - p.x, s.y + 7 + Math.sin(t * 2) - p.y, s.z + Math.cos(t) * 9 - p.z)
      .multiplyScalar(5)
      .addScaledVector(vel, -3.5);
    vel.addScaledVector(acc, dt);
    p.addScaledVector(vel, dt);
    ref.current.rotation.set(
      THREE.MathUtils.clamp(acc.z / 40, -0.4, 0.4),
      0,
      THREE.MathUtils.clamp(-acc.x / 40, -0.4, 0.4)
    );
  });
  return (
    <group ref={ref} position={[phase * 5, 10, -80]}>
      <Fitted url="/drone.glb" size={2.2} by="max" />
    </group>
  );
}

function Beacon({ target }) {
  const [x, z] = CHECKPOINTS[target];
  const mat = useMemo(
    () =>
      new THREE.ShaderMaterial({
        uniforms: { uTime: FX.uTime },
        vertexShader: `varying vec2 vUv; varying vec3 vN, vV;
void main() {
  vUv = uv;
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vN = normalize(mat3(modelMatrix) * normal);
  vV = normalize(cameraPosition - wp.xyz);
  gl_Position = projectionMatrix * viewMatrix * wp;
}`,
        fragmentShader: `uniform float uTime; varying vec2 vUv; varying vec3 vN, vV;
void main() {
  float edge = pow(1.0 - abs(dot(normalize(vN), normalize(vV))), 1.6);
  float pulse = 0.55 + 0.45 * sin(vUv.y * 26.0 - uTime * 5.0);
  float fade = smoothstep(1.0, 0.15, vUv.y);
  vec3 col = mix(vec3(0.0, 0.94, 1.0), vec3(1.0, 0.16, 0.52), pulse * 0.4);
  gl_FragColor = vec4(col, (0.14 + 0.55 * edge * pulse) * fade);
}`,
        transparent: true,
        side: THREE.DoubleSide,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    []
  );

  useEffect(() => () => mat.dispose(), [mat]);

  return (
    <group position={[x, 0, z]}>
      <mesh position={[0, 32, 0]} material={mat}>
        <cylinderGeometry args={[2.4, 3.6, 64, 20, 1, true]} />
      </mesh>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.08, 0]}>
        <ringGeometry args={[3.4, 4.4, 28]} />
        <meshBasicMaterial color="#00f0ff" side={THREE.DoubleSide} />
      </mesh>
    </group>
  );
}

class AppErrorBoundary extends React.Component {
  state = { error: null };
  static getDerivedStateFromError(error) {
    return { error };
  }
  render() {
    if (this.state.error) {
      return (
        <div
          style={{
            minHeight: '100dvh',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: '#09091a',
            color: '#fff',
            fontFamily: 'system-ui, sans-serif',
            padding: 24,
          }}
        >
          <div style={{ maxWidth: 480, background: '#161630', padding: 20, borderRadius: 14 }}>
            <div style={{ fontWeight: 800, marginBottom: 8 }}>Render Error</div>
            <pre style={{ whiteSpace: 'pre-wrap', fontSize: 12, color: '#fda4af' }}>
              {this.state.error?.message || String(this.state.error)}
            </pre>
            <button
              onClick={() => window.location.reload()}
              style={{
                marginTop: 10,
                border: 'none',
                borderRadius: 999,
                padding: '8px 16px',
                fontWeight: 700,
                background: '#00f0ff',
                color: '#09091a',
                cursor: 'pointer',
              }}
            >
              Restart
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

class Safe extends React.Component {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(e) {
    this.props.onError?.(`${this.props.name}: ${e.message}`);
  }
  render() {
    const f = this.props.fallback ?? null;
    return this.state.failed ? f : <Suspense fallback={f}>{this.props.children}</Suspense>;
  }
}

function Minimap({ hud, target, worldRef, size }) {
  const ref = useRef();
  useEffect(() => {
    const c = ref.current.getContext('2d');
    const half = size / 2;
    const k = size === 96 ? 0.24 : 0.4;
    const X = (x) => half + (x - (hud.x ?? 0)) * k;
    const Y = (z) => half + (z - (hud.z ?? 0)) * k;

    c.fillStyle = '#0c4a6e';
    c.fillRect(0, 0, size, size);
    c.fillStyle = '#a18863';
    c.fillRect(X(-SHORE - 16), Y(-SHORE - 16), (2 * SHORE + 32) * k, (2 * SHORE + 32) * k);
    c.fillStyle = '#365940';
    c.fillRect(X(-HALF - 12), Y(-HALF - 12), (2 * HALF + 24) * k, (2 * HALF + 24) * k);

    c.fillStyle = '#222';
    LINES.forEach((l) => {
      c.fillRect(X(l - 7), Y(-EDGE), 14 * k, 2 * EDGE * k);
      c.fillRect(X(-EDGE), Y(l - 7), 2 * EDGE * k, 14 * k);
    });

    c.fillStyle = '#cbd5e1';
    worldRef.current?.houses.forEach((h) => {
      const o = h.obb;
      c.fillRect(X(o.x) - 1.5, Y(o.z) - 1.5, 3, 3);
    });

    const [tx, tz] = CHECKPOINTS[target];
    c.fillStyle = '#00f0ff';
    c.beginPath();
    c.arc(THREE.MathUtils.clamp(X(tx), 6, size - 6), THREE.MathUtils.clamp(Y(tz), 6, size - 6), 4, 0, Math.PI * 2);
    c.fill();

    c.save();
    c.translate(half, half);
    c.rotate(Math.PI - (hud.h ?? 0));
    c.fillStyle = '#ff2a85';
    c.beginPath();
    c.moveTo(0, -6);
    c.lineTo(4, 5);
    c.lineTo(-4, 5);
    c.fill();
    c.restore();
  }, [hud, target, worldRef, size]);

  return (
    <canvas
      ref={ref}
      width={size}
      height={size}
      style={{
        display: 'block',
        borderRadius: 12,
        border: '1px solid rgba(255,255,255,0.22)',
        boxShadow: '0 6px 18px rgba(0,0,0,0.45)',
      }}
    />
  );
}

function Loading() {
  const { active, progress } = useProgress();
  if (!active) return null;
  return (
    <div
      style={{
        position: 'fixed',
        top: '45%',
        left: 0,
        right: 0,
        textAlign: 'center',
        fontWeight: 800,
        pointerEvents: 'none',
        zIndex: 30,
        textShadow: '0 2px 10px rgba(0,0,0,0.85)',
      }}
    >
      Loading {Math.round(progress)}%
    </div>
  );
}

const TIMES = [
  ['Sunset', 17.5],
  ['Day', 12],
  ['Night', 22.5],
];
const WEATHERS = ['clear', 'cloudy', 'overcast', 'rain', 'storm', 'snow', 'fog'];
const VIEWS = ['Chase', 'Wide', 'Hood', 'Cinematic'];
const KEYMAP = {
  w: 'up',
  arrowup: 'up',
  s: 'down',
  arrowdown: 'down',
  a: 'left',
  arrowleft: 'left',
  d: 'right',
  arrowright: 'right',
  shift: 'boost',
  ' ': 'drift',
};

const btn = {
  border: '1px solid #ffffff33',
  borderRadius: 999,
  padding: IS_MOBILE ? '6px 10px' : '7px 13px',
  background: '#0c101ed4',
  color: '#fff',
  fontWeight: 700,
  fontSize: IS_MOBILE ? 11 : 12,
  cursor: 'pointer',
  touchAction: 'none',
  whiteSpace: 'nowrap',
  flexShrink: 0,
};

function ViceCityGame() {
  const [time, setTime] = useState(0);
  const [weather, setWeather] = useState(0);
  const [view, setView] = useState(0);
  const [quake, setQuake] = useState(0);
  const [neon, setNeon] = useState(true);
  const [sfx, setSfx] = useState(false);
  const [showPad, setShowPad] = useState(IS_MOBILE);
  const [target, setTarget] = useState(0);
  const [score, setScore] = useState(0);
  const [hud, setHud] = useState({ kmh: 0, gear: 1, nitro: 100, boosting: false });
  const [errors, setErrors] = useState([]);

  const keys = useRef({});
  const car = useRef(newCar());
  const worldRef = useRef(null);
  const waterRef = useRef(null);

  const onError = useCallback((m) => setErrors((e) => (e.includes(m) ? e : [...e, m])), []);
  const reset = useCallback(() => Object.assign(car.current, newCar()), []);

  const toggleSfx = useCallback(() => {
    setSfx((prev) => {
      const next = !prev;
      audio.setEnabled(next);
      return next;
    });
  }, []);

  useEffect(() => {
    const set = (down) => (e) => {
      const k = e.key.toLowerCase();
      if (KEYMAP[k]) {
        keys.current[KEYMAP[k]] = down;
        e.preventDefault();
      }
      if (!down || e.repeat) return;
      if (k === 'c') setView((v) => (v + 1) % VIEWS.length);
      if (k === 'q') setQuake((q) => q + 1);
      if (k === 'r') reset();
      if (k === 'h') audio.playHorn();
    };
    const dn = set(true);
    const up = set(false);
    const clear = () => {
      keys.current = {};
    };
    addEventListener('keydown', dn);
    addEventListener('keyup', up);
    addEventListener('blur', clear);
    return () => {
      removeEventListener('keydown', dn);
      removeEventListener('keyup', up);
      removeEventListener('blur', clear);
    };
  }, [reset]);

  const night = TIMES[time][0] === 'Night';

  const touchBtn = (label, key, extraStyle = {}) => (
    <button
      style={{
        ...btn,
        width: 64,
        height: 58,
        borderRadius: 16,
        fontSize: 16,
        padding: 0,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        ...extraStyle,
      }}
      onContextMenu={(e) => e.preventDefault()}
      onPointerDown={(e) => {
        e.preventDefault();
        e.currentTarget.setPointerCapture?.(e.pointerId);
        keys.current[key] = true;
      }}
      onPointerUp={() => {
        keys.current[key] = false;
      }}
      onPointerCancel={() => {
        keys.current[key] = false;
      }}
      onLostPointerCapture={() => {
        keys.current[key] = false;
      }}
    >
      {label}
    </button>
  );

  const model = (name, el) => (
    <Safe name={name} onError={onError}>
      {el}
    </Safe>
  );

  const safeBottom = 'calc(12px + env(safe-area-inset-bottom, 0px))';

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        width: '100vw',
        height: '100dvh',
        overflow: 'hidden',
        fontFamily: 'system-ui, sans-serif',
        color: '#fff',
        userSelect: 'none',
        WebkitUserSelect: 'none',
        touchAction: 'none',
      }}
    >
      <Canvas
        shadows={!IS_MOBILE}
        dpr={IS_MOBILE ? 1 : [1, 1.25]}
        camera={{ position: [3.5, 4, -100], fov: 52, near: 0.3, far: IS_MOBILE ? 2400 : 4500 }}
        gl={{ antialias: !IS_MOBILE, powerPreference: 'high-performance', toneMapping: THREE.ACESFilmicToneMapping }}
      >
        <Environmental
          hour={TIMES[time][1]}
          weather={WEATHERS[weather]}
          quake={quake}
          worldRef={worldRef}
          waterRef={waterRef}
          car={car}
          onError={onError}
        />

        {!IS_MOBILE && (
          <Environment resolution={64} frames={1}>
            <Lightformer intensity={night ? 0.4 : 1.4} position={[0, 12, 0]} rotation-x={Math.PI / 2} scale={28} />
            <Lightformer
              intensity={night ? 0.6 : 1}
              color={night ? '#ff2a85' : '#ffcf9e'}
              position={[14, 4, 8]}
              rotation-y={-Math.PI / 2}
              scale={[18, 6, 1]}
            />
            <Lightformer intensity={0.7} color="#00d0ff" position={[-14, 4, -8]} rotation-y={Math.PI / 2} scale={[18, 6, 1]} />
          </Environment>
        )}

        <Ground />
        <LampGlows />
        <Beacon target={target} />

        <Player
          keys={keys}
          car={car}
          worldRef={worldRef}
          waterRef={waterRef}
          view={VIEWS[view]}
          neon={neon}
          target={target}
          onHud={setHud}
          onError={onError}
          onCheckpoint={() => {
            setScore((v) => v + 750);
            setTarget((t) => (t + 1) % CHECKPOINTS.length);
          }}
        />
        <CarParticles car={car} />

        {model('tree.glb', <Instanced url="/tree.glb" items={TREES} size={7.5} sway />)}
        {model('lamp.glb', <Instanced url="/lamp.glb" items={LAMPS} size={6} />)}
        {model('bench.glb', <Instanced url="/bench.glb" items={BENCHES} size={2.4} by="max" />)}
        {model('busstop.glb', <Instanced url="/busstop.glb" items={STOPS} size={3.2} />)}
        {model('billboard.glb', <Instanced url="/billboard.glb" items={BOARDS} size={9} />)}
        {model('cone.glb', <Cones car={car} />)}
        {model('parrot.glb', <Parrot car={car} />)}
        {model('airship.glb', <Airship />)}
        {model(
          'drone.glb',
          <>
            <Drone car={car} phase={0} />
            {!IS_MOBILE && <Drone car={car} phase={3} />}
          </>
        )}
      </Canvas>

      {/* Top Bar — all controls accessible on both PC & mobile */}
      <div
        style={{
          position: 'fixed',
          top: 'calc(8px + env(safe-area-inset-top, 0px))',
          left: 8,
          right: 8,
          zIndex: 20,
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          overflowX: 'auto',
          WebkitOverflowScrolling: 'touch',
          paddingBottom: 2,
        }}
      >
        <b style={{ ...btn, color: '#4ade80', marginRight: 'auto' }}>${score.toLocaleString()}</b>
        <button style={btn} onClick={(e) => { setTime((time + 1) % TIMES.length); e.currentTarget.blur(); }}>
          {TIMES[time][0]}
        </button>
        <button style={btn} onClick={(e) => { setWeather((weather + 1) % WEATHERS.length); e.currentTarget.blur(); }}>
          {WEATHERS[weather]}
        </button>
        <button style={btn} onClick={(e) => { setView((view + 1) % VIEWS.length); e.currentTarget.blur(); }}>
          {VIEWS[view]}
        </button>
        <button style={btn} onClick={(e) => { setQuake((q) => q + 1); e.currentTarget.blur(); }}>
          Quake
        </button>
        <button
          style={{ ...btn, background: neon ? 'linear-gradient(135deg,#ff2a85,#ff7b00)' : '#0c101ed4' }}
          onClick={(e) => { setNeon((n) => !n); e.currentTarget.blur(); }}
        >
          Neon
        </button>
        <button
          style={{ ...btn, background: sfx ? 'linear-gradient(135deg,#0ea5e9,#06b6d4)' : '#0c101ed4' }}
          onClick={(e) => { toggleSfx(); e.currentTarget.blur(); }}
        >
          {sfx ? 'SFX' : 'Mute'}
        </button>
        <button
          style={{ ...btn, background: showPad ? 'linear-gradient(135deg,#8b5cf6,#ec4899)' : '#0c101ed4' }}
          onClick={(e) => { setShowPad((p) => !p); e.currentTarget.blur(); }}
        >
          Pad
        </button>
        <button style={btn} onClick={(e) => { reset(); e.currentTarget.blur(); }}>
          Reset
        </button>
      </div>

      {/* Minimap + Nitro Bar */}
      <div
        style={{
          position: 'fixed',
          left: 10,
          ...(showPad
            ? { top: 'calc(50px + env(safe-area-inset-top, 0px))' }
            : { bottom: safeBottom }),
          zIndex: 15,
          display: 'flex',
          flexDirection: 'column',
          gap: 5,
          pointerEvents: 'none',
        }}
      >
        <Minimap hud={hud} target={target} worldRef={worldRef} size={showPad ? 96 : 150} />
        <div
          style={{
            width: showPad ? 96 : 150,
            height: 6,
            borderRadius: 999,
            background: '#0c101ecc',
            overflow: 'hidden',
            border: '1px solid rgba(255,255,255,0.2)',
          }}
        >
          <div
            style={{
              width: `${hud.nitro}%`,
              height: '100%',
              background: hud.boosting ? 'linear-gradient(90deg,#ff2a85,#ff9900)' : 'linear-gradient(90deg,#00f0ff,#38bdf8)',
              transition: 'width 0.08s linear',
            }}
          />
        </div>
      </div>

      {/* Dual-Thumb Mobile Controls */}
      {showPad && (
        <>
          <div
            style={{
              position: 'fixed',
              left: 12,
              bottom: safeBottom,
              zIndex: 20,
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            <button
              style={{ ...btn, width: 52, height: 34, borderRadius: 12, padding: 0 }}
              onPointerDown={() => audio.playHorn()}
            >
              Horn
            </button>
            <div style={{ display: 'flex', gap: 10 }}>
              {touchBtn('◀', 'left')}
              {touchBtn('▶', 'right')}
            </div>
          </div>

          <div
            style={{
              position: 'fixed',
              right: 12,
              bottom: safeBottom,
              zIndex: 20,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'flex-end',
              gap: 8,
            }}
          >
            <div style={{ display: 'flex', gap: 8 }}>
              {touchBtn('NOS', 'boost', {
                height: 44,
                fontSize: 12,
                background: 'rgba(255,42,133,0.82)',
              })}
              {touchBtn('DRF', 'drift', {
                height: 44,
                fontSize: 12,
                background: 'rgba(0,240,255,0.8)',
                color: '#09091a',
              })}
            </div>
            <div style={{ display: 'flex', gap: 10 }}>
              {touchBtn('▼', 'down')}
              {touchBtn('▲', 'up', { background: 'rgba(34,197,94,0.82)' })}
            </div>
          </div>
        </>
      )}

      {/* Speedometer */}
      <div
        style={{
          position: 'fixed',
          bottom: safeBottom,
          ...(showPad
            ? { left: '50%', transform: 'translateX(-50%)' }
            : { right: 12 }),
          zIndex: 15,
          pointerEvents: 'none',
          textAlign: showPad ? 'center' : 'right',
        }}
      >
        <div style={{ ...btn, borderRadius: 14, padding: showPad ? '6px 12px' : '8px 14px', cursor: 'default' }}>
          <span style={{ fontSize: showPad ? 22 : 34, fontWeight: 900 }}>{hud.kmh}</span>{' '}
          <span style={{ opacity: 0.78, fontSize: showPad ? 11 : 12 }}>km/h • G{hud.gear}</span>
          {!showPad && (
            <div style={{ fontSize: 10, opacity: 0.7, marginTop: 2 }}>
              WASD Drive • Space Drift • Shift NOS • C Cam • Q Quake • R Reset • H Horn
            </div>
          )}
        </div>
      </div>

      <Loading />

      {errors.length > 0 && (
        <div
          style={{
            position: 'fixed',
            top: 56,
            right: 10,
            maxWidth: 260,
            zIndex: 25,
            background: '#7f1d1dee',
            padding: 8,
            borderRadius: 10,
            fontSize: 10,
          }}
        >
          {errors.map((e) => (
            <div key={e}>{e}</div>
          ))}
        </div>
      )}
    </div>
  );
}

export default function App() {
  return (
    <AppErrorBoundary>
      <ViceCityGame />
    </AppErrorBoundary>
  );
}
