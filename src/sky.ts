import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';

const WHITE_TEX = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
WHITE_TEX.needsUpdate = true;

export type WeatherName = 'clear' | 'cloudy' | 'overcast' | 'rain' | 'storm' | 'snow' | 'fog';

export interface WeatherState {
  coverage: number;
  density: number;
  rain: number;
  snow: number;
  visibility: number;
  wind: number;
  storm: number;
}

export interface SkyOptions {
  sunUrl?: string;
  moonUrl?: string;
  hour?: number;
  day?: number;
  dayLength?: number;
  latitude?: number;
  moonAge?: number;
  weather?: WeatherName;
  autoWeather?: boolean;
  cloudSteps?: number;
  maxDrops?: number;
}

const WEATHER: Record<WeatherName, WeatherState> = {
  clear: { coverage: 0.22, density: 0.5, rain: 0, snow: 0, visibility: 20000, wind: 3, storm: 0 },
  cloudy: { coverage: 0.55, density: 0.7, rain: 0, snow: 0, visibility: 15000, wind: 6, storm: 0 },
  overcast: { coverage: 0.85, density: 0.9, rain: 0, snow: 0, visibility: 8000, wind: 7, storm: 0 },
  rain: { coverage: 0.9, density: 1.1, rain: 0.6, snow: 0, visibility: 2500, wind: 8, storm: 0 },
  storm: { coverage: 1, density: 1.6, rain: 1, snow: 0, visibility: 1200, wind: 16, storm: 1 },
  snow: { coverage: 0.85, density: 0.8, rain: 0, snow: 0.8, visibility: 900, wind: 3, storm: 0 },
  fog: { coverage: 0.5, density: 0.5, rain: 0, snow: 0, visibility: 180, wind: 1, storm: 0 },
};

const NEXT: Record<WeatherName, WeatherName[]> = {
  clear: ['clear', 'cloudy', 'fog'],
  cloudy: ['clear', 'overcast', 'cloudy'],
  overcast: ['cloudy', 'rain', 'snow'],
  rain: ['overcast', 'storm', 'cloudy'],
  storm: ['rain', 'overcast'],
  snow: ['overcast', 'cloudy'],
  fog: ['clear', 'cloudy'],
};

const TILT = THREE.MathUtils.degToRad(23.44);
const SYNODIC = 29.530589;
const TAU_R = new THREE.Vector3(0.0487, 0.1134, 0.278);
const TAU_M = 0.026;

const SKY_COMMON = `
uniform vec3 uSunDir, uMoonDir;
uniform float uOvercast, uMoonLit, uFlash, uStorm;
const vec3 TAU_R = vec3(0.0487, 0.1134, 0.278);
const float TAU_M = 0.026;
float airmass(float y) {
  float c = clamp(y, 0.0, 1.0);
  float z = degrees(acos(c));
  return 1.0 / (c + 0.50572 * pow(96.07995 - z, -1.6364));
}
vec3 scatter(vec3 r, vec3 s) {
  float mu = dot(r, s);
  float pr = 0.0596831 * (1.0 + mu * mu);
  float g = 0.76;
  float pm = 0.1193662 * (1.0 - g * g) * (1.0 + mu * mu) / ((2.0 + g * g) * pow(1.0 + g * g - 2.0 * g * mu, 1.5));
  vec3 ext = TAU_R + 1.11 * TAU_M;
  vec3 sunT = exp(-(ext + vec3(0.021, 0.045, 0.002)) * airmass(s.y));
  vec3 inside = (TAU_R * pr + TAU_M * pm) / ext * (1.0 - exp(-ext * airmass(r.y)));
  return inside * sunT * 22.0 * smoothstep(-0.2, 0.08, s.y);
}
vec3 skyColor(vec3 r) {
  vec3 c = scatter(r, uSunDir);
  c += scatter(r, uMoonDir) * vec3(0.5, 0.65, 1.0) * 0.012 * uMoonLit;
  c += mix(vec3(0.004, 0.006, 0.012), vec3(0.0008, 0.0012, 0.004), clamp(r.y, 0.0, 1.0));
  float day = smoothstep(-0.12, 0.3, uSunDir.y);
  vec3 grey = mix(vec3(0.004, 0.005, 0.008), vec3(0.32, 0.36, 0.42), day) * (1.0 - 0.35 * clamp(r.y, 0.0, 1.0)) * (1.0 - 0.65 * uStorm);
  c = mix(c, grey, uOvercast);
  return c + vec3(0.6, 0.65, 0.9) * uFlash;
}
`;

const DOME_VERTEX = `
varying vec3 vDir;
void main() {
  vDir = position;
  gl_Position = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0);
  gl_Position.z = gl_Position.w * 0.999999;
}
`;

const OUTPUT = `
#include <tonemapping_fragment>
#include <colorspace_fragment>
`;

const DOME_FRAGMENT = `
${SKY_COMMON}
uniform mat3 uStars;
uniform float uTime;
varying vec3 vDir;
float hash3(vec3 p) {
  p = fract(p * 0.3183099 + vec3(0.1, 0.2, 0.3));
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}
void main() {
  vec3 r = normalize(vDir);
  vec3 c = skyColor(r);
  float night = (1.0 - smoothstep(-0.2, 0.0, uSunDir.y)) * (1.0 - uOvercast) * smoothstep(0.0, 0.15, r.y);
  vec3 p = uStars * r * 220.0;
  vec3 cell = floor(p);
  float h = hash3(cell);
  float star = step(0.994, h) * smoothstep(0.45, 0.0, length(fract(p) - 0.5));
  float twinkle = 0.75 + 0.25 * sin(uTime * 3.0 + h * 900.0);
  c += star * twinkle * night * mix(vec3(0.7, 0.8, 1.0), vec3(1.0, 0.85, 0.7), hash3(cell + 7.0)) * 1.6;
  float clear = 1.0 - uOvercast;
  c += vec3(1.0, 0.65, 0.35) * pow(max(dot(r, uSunDir), 0.0), 900.0) * 2.0 * clear * smoothstep(-0.08, 0.05, uSunDir.y);
  c += vec3(0.3, 0.4, 0.6) * pow(max(dot(r, uMoonDir), 0.0), 700.0) * 0.12 * uMoonLit * clear;
  gl_FragColor = vec4(c, 1.0);
  ${OUTPUT}
}
`;

const CLOUD_FRAGMENT = `
precision highp sampler3D;
${SKY_COMMON}
uniform sampler3D uNoise;
uniform vec3 uCloudSun, uCloudAmbient, uWindOffset, uSun;
uniform float uCoverage, uDensity, uCameraY;
varying vec3 vDir;
const float BASE = 900.0;
const float TOP = 2100.0;
const float PLANET = 600000.0;
float shell(float height, float ry) {
  float b = ry * (PLANET + uCameraY);
  float c = (uCameraY - height) * (2.0 * PLANET + uCameraY + height);
  return -b + sqrt(max(b * b - c, 0.0));
}
float densityAt(vec3 p) {
  float h = (p.y - BASE) / (TOP - BASE);
  if (h <= 0.0 || h >= 1.0) return 0.0;
  float profile = smoothstep(0.0, 0.15, h) * smoothstep(1.0, 0.45, h);
  vec3 q = p + uWindOffset;
  float shape = texture(uNoise, q / 5200.0).r * 0.75 + texture(uNoise, q / 1700.0).r * 0.25;
  float d = shape * mix(0.7, 1.0, profile) - (1.0 - uCoverage) * 0.75 - 0.12;
  d -= (1.0 - texture(uNoise, q / 420.0).r) * 0.12;
  return clamp(d * 4.0, 0.0, 1.0) * profile;
}
float hg(float mu, float g) {
  return (1.0 - g * g) / (12.566371 * pow(1.0 + g * g - 2.0 * g * mu, 1.5));
}
void main() {
  vec3 r = normalize(vDir);
  if (r.y < 0.005 || uCameraY > BASE) discard;
  float t0 = shell(BASE, r.y);
  float t1 = min(shell(TOP, r.y), t0 + 7000.0);
  float dt = (t1 - t0) / float(STEPS);
  float jitter = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453);
  float mu = dot(r, uSun);
  float phase = mix(hg(mu, 0.6), hg(mu, -0.25), 0.4) * 12.566371;
  float trans = 1.0;
  vec3 light = vec3(0.0);
  for (int i = 0; i < STEPS; i++) {
    float t = t0 + dt * (float(i) + jitter);
    vec3 p = vec3(r.x * t, uCameraY + r.y * t, r.z * t);
    p.y = BASE + (t - t0) / max(shell(TOP, r.y) - t0, 1.0) * (TOP - BASE);
    float d = densityAt(p);
    if (d <= 0.001) continue;
    float tau = 0.0;
    for (int j = 1; j <= 2; j++) tau += densityAt(p + uSun * (float(j * j) * 55.0));
    tau *= uDensity * 2.2;
    float beer = max(exp(-tau), 0.25 * exp(-tau * 0.2));
    float powder = 1.0 - 0.5 * exp(-d * 6.0);
    float h = (p.y - BASE) / (TOP - BASE);
    vec3 source = uCloudSun * beer * powder * phase + uCloudAmbient * (0.5 + 0.7 * h) + vec3(2.0, 2.2, 3.0) * uFlash * d;
    float step_ = exp(-d * uDensity * 0.02 * dt);
    light += trans * (1.0 - step_) * source;
    trans *= step_;
    if (trans < 0.02) break;
  }
  float alpha = 1.0 - trans;
  if (alpha < 0.003) discard;
  float far = 1.0 - exp(-t0 / 28000.0);
  vec3 color = mix(light / alpha, skyColor(r), far);
  gl_FragColor = vec4(color, alpha * smoothstep(0.005, 0.07, r.y));
  ${OUTPUT}
}
`;

const BODY_VERTEX = `
varying vec2 vUv;
varying vec3 vNormalW, vView;
void main() {
  vUv = uv;
  vec4 w = modelMatrix * vec4(position, 1.0);
  vNormalW = normalize(mat3(modelMatrix) * normal);
  vView = cameraPosition - w.xyz;
  gl_Position = projectionMatrix * viewMatrix * w;
}
`;

const BODY_FRAGMENT = `
uniform sampler2D map;
uniform vec3 uTint, uSunDir;
uniform float uIsMoon;
varying vec2 vUv;
varying vec3 vNormalW, vView;
void main() {
  vec3 albedo = texture2D(map, vUv).rgb;
  vec3 n = normalize(vNormalW);
  float mu = max(dot(n, normalize(vView)), 0.0);
  vec3 c;
  if (uIsMoon > 0.5) {
    float mu0 = max(dot(n, uSunDir), 0.0);
    float lommel = 2.0 * mu0 / max(mu0 + mu, 0.001);
    c = albedo * (lommel * 0.9 + 0.18) * uTint;
  } else {
    c = (albedo * 6.0 + 2.0) * (0.4 + 0.6 * mu) * uTint;
  }
  gl_FragColor = vec4(c, 1.0);
  ${OUTPUT}
}
`;

const DROP_VERTEX = `
attribute vec3 seed;
uniform vec3 uBox, uOffset, uVelocity;
uniform float uTime;
varying vec2 vCorner;
void main() {
  vec3 p = seed * uBox + uOffset;
  #ifdef SNOW
    p.x += sin(uTime * 1.3 + seed.y * 40.0) * 0.35;
    p.z += cos(uTime * 1.1 + seed.x * 40.0) * 0.35;
  #endif
  p = mod(p - cameraPosition, uBox) - 0.5 * uBox + cameraPosition;
  #ifdef SNOW
    vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
    vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
    p += (right * position.x + up * position.y) * (0.025 + 0.025 * seed.z);
  #else
    vec3 axis = normalize(uVelocity);
    vec3 side = normalize(cross(axis, p - cameraPosition));
    p += side * position.x * 0.006 + axis * position.y * length(uVelocity) * 0.03;
  #endif
  vCorner = position.xy;
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
}
`;

const DROP_FRAGMENT = `
uniform float uBright;
varying vec2 vCorner;
void main() {
  #ifdef SNOW
    float a = smoothstep(1.0, 0.3, length(vCorner)) * 0.9;
    vec3 c = vec3(0.9, 0.93, 1.0) * uBright;
  #else
    float a = (1.0 - abs(vCorner.x)) * (1.0 - abs(vCorner.y)) * 0.55;
    vec3 c = vec3(0.6, 0.7, 0.85) * uBright;
  #endif
  gl_FragColor = vec4(c, a);
  ${OUTPUT}
}
`;

function buildNoise(size = 48): THREE.Data3DTexture {
  let seed = 9001;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const field = new Float32Array(size ** 3);
  let weight = 1;
  for (const period of [4, 8, 16, 24]) {
    const lattice = Float32Array.from({ length: period ** 3 }, random);
    const at = (x: number, y: number, z: number) =>
      lattice[(x % period) + period * ((y % period) + period * (z % period))];
    const smooth = (t: number) => t * t * (3 - 2 * t);
    const mix = THREE.MathUtils.lerp;
    let i = 0;
    for (let z = 0; z < size; z++)
      for (let y = 0; y < size; y++)
        for (let x = 0; x < size; x++) {
          const px = (x * period) / size, py = (y * period) / size, pz = (z * period) / size;
          const ix = Math.floor(px), iy = Math.floor(py), iz = Math.floor(pz);
          const fx = smooth(px - ix), fy = smooth(py - iy), fz = smooth(pz - iz);
          const a = mix(at(ix, iy, iz), at(ix + 1, iy, iz), fx);
          const b = mix(at(ix, iy + 1, iz), at(ix + 1, iy + 1, iz), fx);
          const c = mix(at(ix, iy, iz + 1), at(ix + 1, iy, iz + 1), fx);
          const d = mix(at(ix, iy + 1, iz + 1), at(ix + 1, iy + 1, iz + 1), fx);
          field[i++] += mix(mix(a, b, fy), mix(c, d, fy), fz) * weight;
        }
    weight *= 0.5;
  }
  let low = Infinity, high = -Infinity;
  for (const v of field) {
    low = Math.min(low, v);
    high = Math.max(high, v);
  }
  const data = new Uint8Array(field.length);
  field.forEach((v, i) => (data[i] = ((v - low) / (high - low)) * 255));
  const texture = new THREE.Data3DTexture(data, size, size, size);
  texture.format = THREE.RedFormat;
  texture.minFilter = texture.magFilter = THREE.LinearFilter;
  texture.wrapS = texture.wrapT = texture.wrapR = THREE.RepeatWrapping;
  texture.unpackAlignment = 1;
  texture.needsUpdate = true;
  return texture;
}

function airmass(y: number): number {
  const c = THREE.MathUtils.clamp(y, 0, 1);
  const z = THREE.MathUtils.radToDeg(Math.acos(c));
  return 1 / (c + 0.50572 * Math.pow(96.07995 - z, -1.6364));
}

function transmittance(y: number, out: THREE.Color): THREE.Color {
  const m = airmass(y);
  return out.setRGB(
    Math.exp(-(TAU_R.x + 1.11 * TAU_M + 0.021) * m),
    Math.exp(-(TAU_R.y + 1.11 * TAU_M + 0.045) * m),
    Math.exp(-(TAU_R.z + 1.11 * TAU_M + 0.002) * m)
  );
}

type Precipitation = THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;

interface WaterLike extends THREE.Object3D {
  addDrop?(x: number, z: number, radius?: number, strength?: number): void;
}

export class Sky extends THREE.Group {
  hour: number;
  day: number;
  wetness = 0;
  snowCover = 0;
  onThunder?: (delaySeconds: number, distanceMetres: number) => void;
  readonly state: WeatherState;
  readonly light = new THREE.DirectionalLight(0xffffff, 3);
  readonly ambient = new THREE.HemisphereLight(0xbdd7ff, 0x50483c, 1);
  readonly sunDirection = new THREE.Vector3();
  readonly moonDirection = new THREE.Vector3();
  readonly ready: Promise<void>;

  private weather: WeatherName;
  private transition = 20;
  private weatherTimer = 120;
  private time = 0;
  private flash = 0;
  private disposed = false;
  private water: WaterLike | null = null;
  private waterColors: [THREE.Color, THREE.Color, THREE.Color, THREE.Color] | null = null;
  private sunBody: THREE.Group | null = null;
  private moonBody: THREE.Group | null = null;
  private mixer: THREE.AnimationMixer | null = null;
  private readonly fog = new THREE.FogExp2(0x9fb4c8, 0.0001);
  private readonly options: Required<SkyOptions>;
  private readonly noise: THREE.Data3DTexture | null;
  private readonly dome: THREE.Mesh;
  private readonly clouds: THREE.Mesh;
  private readonly rain: Precipitation;
  private readonly snow: Precipitation;
  private readonly sunTint = new THREE.Color();
  private readonly moonTint = new THREE.Color();
  private readonly eyeScratch = new THREE.Vector3();
  private readonly poleScratch = new THREE.Vector3();
  private readonly starMatScratch = new THREE.Matrix4();
  private readonly cloudDayColor = new THREE.Color(0.3, 0.4, 0.55);
  private readonly fogDayColor = new THREE.Color(0.45, 0.55, 0.68);
  private readonly uniforms = {
    uSunDir: { value: new THREE.Vector3() },
    uMoonDir: { value: new THREE.Vector3() },
    uSun: { value: new THREE.Vector3() },
    uSunLight: { value: new THREE.Color() },
    uOvercast: { value: 0 },
    uMoonLit: { value: 1 },
    uFlash: { value: 0 },
    uStorm: { value: 0 },
    uTime: { value: 0 },
    uStars: { value: new THREE.Matrix3() },
    uNoise: { value: null as THREE.Data3DTexture | null },
    uCloudSun: { value: new THREE.Color() },
    uCloudAmbient: { value: new THREE.Color() },
    uWindOffset: { value: new THREE.Vector3() },
    uCoverage: { value: 0 },
    uDensity: { value: 1 },
    uCameraY: { value: 0 },
  };

  constructor(private readonly scene: THREE.Scene, options: SkyOptions = {}) {
    super();
    this.options = {
      sunUrl: 'sun.glb',
      moonUrl: 'moon.glb',
      hour: 9,
      day: 172,
      dayLength: 900,
      latitude: 25.3,
      moonAge: 12,
      weather: 'clear',
      autoWeather: false,
      cloudSteps: 16,
      maxDrops: 4000,
      ...options,
    };
    this.hour = this.options.hour;
    this.day = this.options.day;
    this.weather = this.options.weather;
    this.state = { ...WEATHER[this.weather] };
    this.noise = this.options.cloudSteps > 0 ? buildNoise() : null;
    this.uniforms.uNoise.value = this.noise;

    const sphere = new THREE.SphereGeometry(1, 32, 16);
    this.dome = new THREE.Mesh(
      sphere,
      new THREE.ShaderMaterial({
        uniforms: this.uniforms,
        vertexShader: DOME_VERTEX,
        fragmentShader: DOME_FRAGMENT,
        side: THREE.BackSide,
        depthWrite: false,
        depthTest: false,
      })
    );
    this.dome.renderOrder = -30;

    this.clouds = new THREE.Mesh(
      sphere,
      new THREE.ShaderMaterial({
        uniforms: this.uniforms,
        defines: { STEPS: Math.max(1, this.options.cloudSteps) },
        vertexShader: DOME_VERTEX,
        fragmentShader: CLOUD_FRAGMENT,
        side: THREE.BackSide,
        transparent: true,
        depthWrite: false,
      })
    );
    this.clouds.renderOrder = -10;
    this.clouds.visible = this.options.cloudSteps > 0;

    this.rain = this.buildPrecipitation(false);
    this.snow = this.buildPrecipitation(true);
    for (const mesh of [this.dome, this.clouds, this.rain, this.snow]) mesh.frustumCulled = false;

    const shadowRes = this.options.cloudSteps > 0 ? 1024 : 512;
    this.light.castShadow = this.options.cloudSteps > 0;
    this.light.shadow.mapSize.set(shadowRes, shadowRes);
    this.light.shadow.bias = -0.0005;
    Object.assign(this.light.shadow.camera, { left: -60, right: 60, top: 60, bottom: -60, near: 1, far: 400 });

    this.add(this.dome, this.clouds, this.rain, this.snow, this.light, this.light.target, this.ambient);
    scene.add(this);
    scene.fog = this.fog;
    this.ready = this.loadBodies();
  }

  setWeather(name: WeatherName, seconds = 20): void {
    this.weather = name;
    this.transition = Math.max(seconds, 0.01);
  }

  setTime(hour: number): void {
    this.hour = ((hour % 24) + 24) % 24;
  }

  connectWater(water: WaterLike): void {
    const meshes = water.children as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>[];
    const sea = meshes.find((m) => m.material.fragmentShader.includes('uScatter'));
    const oldSky = meshes.find((m) => m !== sea);
    if (!sea) throw new Error('Sea mesh not found');
    if (oldSky) oldSky.visible = false;

    const swap = (source: string, find: string | RegExp, replacement: string) => {
      const result = source.replace(find, () => replacement);
      if (result === source) throw new Error(`water.ts shader does not match: ${find}`);
      return result;
    };
    let code = sea.material.fragmentShader;
    code = swap(code, /uniform vec3 uSun;\s*vec3 skyColor[\s\S]*?\n}\n/, `uniform vec3 uSun, uSunLight;\n${SKY_COMMON}`);
    code = swap(code, 'vec3(5.0, 4.2, 3.2) * min', 'uSunLight * 1.7 * min');
    code = swap(code, '(0.45 + 0.55 * nl)', '(0.45 + 0.55 * nl) * clamp(uSunDir.y * 3.0, 0.03, 1.0)');
    sea.material.fragmentShader = code;

    const u = sea.material.uniforms;
    const { uSunDir, uMoonDir, uSun, uSunLight, uOvercast, uMoonLit, uFlash, uStorm } = this.uniforms;
    Object.assign(u, { uSunDir, uMoonDir, uSun, uSunLight, uOvercast, uMoonLit, uFlash, uStorm });
    sea.material.needsUpdate = true;
    const deep = u.uDeep.value as THREE.Color;
    const scatter = u.uScatter.value as THREE.Color;
    this.waterColors = [deep, scatter, deep.clone(), scatter.clone()];
    this.water = water;
  }

  update(delta: number, camera: THREE.Camera & { far?: number }): void {
    const dt = Math.min(delta, 0.1);
    this.time += dt;
    this.hour += (dt * 24) / this.options.dayLength;
    while (this.hour >= 24) {
      this.hour -= 24;
      this.day += 1;
    }
    this.updateWeather(dt);
    this.updateAstronomy();

    const s = this.state;
    const u = this.uniforms;
    const eye = camera.getWorldPosition(this.eyeScratch);
    const overcast = THREE.MathUtils.smoothstep(s.coverage, 0.55, 1) * 0.9;
    const sunUp = THREE.MathUtils.smoothstep(this.sunDirection.y, -0.1, 0.05);
    const day = THREE.MathUtils.smoothstep(this.sunDirection.y, -0.12, 0.3);
    const moonUp = THREE.MathUtils.smoothstep(this.moonDirection.y, -0.05, 0.1);

    transmittance(this.sunDirection.y, this.sunTint);
    transmittance(this.moonDirection.y, this.moonTint);

    const useSun = this.sunDirection.y > -0.08;
    const source = useSun ? this.sunDirection : this.moonDirection;
    const sunLight = u.uSunLight.value;
    if (useSun) sunLight.copy(this.sunTint).multiplyScalar(3.2 * sunUp);
    else sunLight.setRGB(0.5, 0.65, 1).multiplyScalar(0.25 * u.uMoonLit.value * moonUp);
    sunLight.multiplyScalar(1 - overcast);

    u.uSun.value.copy(source);
    u.uOvercast.value = overcast;
    u.uCoverage.value = s.coverage;
    u.uDensity.value = s.density;
    u.uFlash.value = this.flash;
    u.uStorm.value = s.storm;
    u.uTime.value = this.time;
    u.uCameraY.value = eye.y;
    u.uWindOffset.value.x += s.wind * dt * 2;
    u.uWindOffset.value.z += s.wind * dt * 0.7;

    if (useSun) u.uCloudSun.value.copy(this.sunTint).multiplyScalar(1.5 * sunUp);
    else u.uCloudSun.value.setRGB(0.5, 0.65, 1).multiplyScalar(0.05 * u.uMoonLit.value * moonUp);
    u.uCloudSun.value.multiplyScalar((1 - 0.6 * overcast) * (1 - 0.7 * s.storm));
    u.uCloudAmbient.value
      .setRGB(0.006, 0.008, 0.015)
      .lerp(this.cloudDayColor, day)
      .multiplyScalar(1 - 0.65 * s.storm);

    this.light.color.copy(sunLight);
    this.light.intensity = 1;
    this.light.position.copy(eye).addScaledVector(source, 200);
    this.light.target.position.copy(eye);
    this.ambient.intensity = THREE.MathUtils.lerp(0.16, 1.1, day) + this.flash * 2;

    this.fog.color.setRGB(0.008, 0.011, 0.02).lerp(this.fogDayColor, day);
    this.fog.density = 1.978 / s.visibility;

    const far = (camera.far ?? 2000) * 0.5;
    this.placeBody(this.sunBody, this.sunDirection, eye, far, 1.6, this.sunTint, 1 - overcast);
    this.placeBody(this.moonBody, this.moonDirection, eye, far, 2.8, this.moonTint, 1 - overcast);
    this.mixer?.update(dt * 0.2);

    const bright = 0.08 + 0.9 * day + this.flash;
    this.updatePrecipitation(this.rain, s.rain, 9.65 - 10.3 * Math.exp(-600 * 0.002), s.wind * 0.35, dt, bright);
    this.updatePrecipitation(this.snow, s.snow, 1.1, s.wind * 0.25, dt, bright);
    this.updateSurfaces(dt, day, eye);
  }

  dispose(): void {
    this.disposed = true;
    this.traverse((object) => {
      const mesh = object as THREE.Mesh;
      if (!mesh.isMesh) return;
      mesh.geometry.dispose();
      const material = mesh.material as THREE.ShaderMaterial;
      const mapTex = material.uniforms?.map?.value;
      if (mapTex && mapTex !== WHITE_TEX) mapTex.dispose();
      material.dispose();
    });
    this.noise?.dispose();
    this.light.shadow.dispose();
    this.scene.fog = null;
    this.scene.remove(this);
  }

  private disposeBody(body: THREE.Group | null): void {
    if (!body) return;
    this.remove(body);
    body.traverse((object) => {
      const mesh = object as THREE.Mesh;
      if (!mesh.isMesh) return;
      mesh.geometry.dispose();
      const material = mesh.material as THREE.ShaderMaterial;
      const mapTex = material.uniforms?.map?.value;
      if (mapTex && mapTex !== WHITE_TEX) mapTex.dispose();
      material.dispose();
    });
  }

  private fallbackBody(isMoon: boolean): THREE.Group {
    const mesh = new THREE.Mesh(
      new THREE.SphereGeometry(1, 20, 14),
      new THREE.ShaderMaterial({
        uniforms: {
          map: { value: WHITE_TEX },
          uTint: { value: new THREE.Color() },
          uSunDir: this.uniforms.uSunDir,
          uIsMoon: { value: isMoon ? 1 : 0 },
        },
        vertexShader: BODY_VERTEX,
        fragmentShader: BODY_FRAGMENT,
        blending: THREE.AdditiveBlending,
        depthTest: false,
        depthWrite: false,
      })
    );
    mesh.renderOrder = -20;
    mesh.frustumCulled = false;
    const g = new THREE.Group();
    g.add(mesh);
    return g;
  }

  private async loadBodies(): Promise<void> {
    this.sunBody = this.fallbackBody(false);
    this.moonBody = this.fallbackBody(true);
    this.add(this.sunBody, this.moonBody);

    const draco = new DRACOLoader().setDecoderPath('https://www.gstatic.com/draco/versioned/decoders/1.5.6/');
    const loader = new GLTFLoader().setDRACOLoader(draco);
    const [sunRes, moonRes] = await Promise.allSettled([
      loader.loadAsync(this.options.sunUrl),
      loader.loadAsync(this.options.moonUrl),
    ]);
    draco.dispose();
    if (this.disposed) return;

    if (sunRes.status === 'fulfilled') {
      this.disposeBody(this.sunBody);
      this.sunBody = this.prepareBody(sunRes.value.scene, false);
      if (sunRes.value.animations.length) {
        this.mixer = new THREE.AnimationMixer(sunRes.value.scene);
        sunRes.value.animations.forEach((clip) => this.mixer!.clipAction(clip).play());
      }
      this.add(this.sunBody);
    }
    if (moonRes.status === 'fulfilled') {
      this.disposeBody(this.moonBody);
      this.moonBody = this.prepareBody(moonRes.value.scene, true);
      this.add(this.moonBody);
    }
  }

  private prepareBody(model: THREE.Object3D, isMoon: boolean): THREE.Group {
    const shells: THREE.Object3D[] = [];
    model.traverse((object) => {
      const mesh = object as THREE.Mesh;
      if (!mesh.isMesh) return;
      const original = mesh.material as THREE.MeshPhysicalMaterial;
      if (!isMoon && (original.transparent || original.transmission > 0)) {
        shells.push(mesh);
        return;
      }
      mesh.material = new THREE.ShaderMaterial({
        uniforms: {
          map: { value: original.map ?? WHITE_TEX },
          uTint: { value: new THREE.Color() },
          uSunDir: this.uniforms.uSunDir,
          uIsMoon: { value: isMoon ? 1 : 0 },
        },
        vertexShader: BODY_VERTEX,
        fragmentShader: BODY_FRAGMENT,
        blending: THREE.AdditiveBlending,
        depthTest: false,
        depthWrite: false,
      });
      mesh.renderOrder = -20;
      mesh.frustumCulled = false;
    });
    shells.forEach((shell) => shell.removeFromParent());

    model.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(model);
    const size = box.getSize(new THREE.Vector3());
    const offset = new THREE.Group();
    offset.position.copy(box.getCenter(new THREE.Vector3())).negate();
    offset.add(model);
    const unit = new THREE.Group();
    unit.scale.setScalar(2 / Math.max(size.x, size.y, size.z, 0.001));
    unit.add(offset);
    const body = new THREE.Group();
    body.add(unit);
    return body;
  }

  private placeBody(
    body: THREE.Group | null,
    direction: THREE.Vector3,
    eye: THREE.Vector3,
    distance: number,
    degrees: number,
    tint: THREE.Color,
    clear: number
  ): void {
    if (!body) return;
    body.visible = direction.y > -0.04 && clear > 0.02;
    body.position.copy(eye).addScaledVector(direction, distance);
    body.scale.setScalar(distance * Math.tan(THREE.MathUtils.degToRad(degrees)));
    body.traverse((object) => {
      const material = (object as THREE.Mesh).material as THREE.ShaderMaterial | undefined;
      material?.uniforms?.uTint.value.copy(tint).multiplyScalar(clear);
    });
  }

  private updateAstronomy(): void {
    const latitude = THREE.MathUtils.degToRad(this.options.latitude);
    const age = (this.options.moonAge + this.day - this.options.day + this.hour / 24) % SYNODIC;
    const phase = (age / SYNODIC) * Math.PI * 2;
    const sunLongitude = (2 * Math.PI * (this.day - 80 + this.hour / 24)) / 365.25;

    const equatorial = (longitude: number) => ({
      ascension: Math.atan2(Math.cos(TILT) * Math.sin(longitude), Math.cos(longitude)),
      declination: Math.asin(Math.sin(TILT) * Math.sin(longitude)),
    });
    const horizontal = (hourAngle: number, dec: number, out: THREE.Vector3) => {
      const east = -Math.cos(dec) * Math.sin(hourAngle);
      const north = Math.cos(latitude) * Math.sin(dec) - Math.sin(latitude) * Math.cos(dec) * Math.cos(hourAngle);
      const up = Math.sin(latitude) * Math.sin(dec) + Math.cos(latitude) * Math.cos(dec) * Math.cos(hourAngle);
      out.set(east, up, -north).normalize();
    };

    const sun = equatorial(sunLongitude);
    const moon = equatorial(sunLongitude + phase);
    const sunHour = THREE.MathUtils.degToRad((this.hour - 12) * 15);
    const sidereal = sunHour + sun.ascension;
    horizontal(sunHour, sun.declination, this.sunDirection);
    horizontal(sidereal - moon.ascension, moon.declination, this.moonDirection);

    this.uniforms.uSunDir.value.copy(this.sunDirection);
    this.uniforms.uMoonDir.value.copy(this.moonDirection);
    this.uniforms.uMoonLit.value = (1 - Math.cos(phase)) / 2;
    this.poleScratch.set(0, Math.sin(latitude), -Math.cos(latitude));
    this.uniforms.uStars.value.setFromMatrix4(this.starMatScratch.makeRotationAxis(this.poleScratch, sidereal));
  }

  private updateWeather(dt: number): void {
    if (this.options.autoWeather) {
      this.weatherTimer -= dt;
      if (this.weatherTimer <= 0) {
        const choices = NEXT[this.weather];
        this.setWeather(choices[Math.floor(Math.random() * choices.length)], 40);
        this.weatherTimer = 90 + Math.random() * 180;
      }
    }
    const target = WEATHER[this.weather];
    const blend = 1 - Math.exp((-3 * dt) / this.transition);
    for (const key of Object.keys(target) as (keyof WeatherState)[]) {
      this.state[key] += (target[key] - this.state[key]) * blend;
    }
    this.flash *= Math.exp(-9 * dt);
    if (this.state.storm > 0.5 && Math.random() < 0.12 * dt) {
      this.flash = 1;
      const distance = 300 + Math.random() * 3700;
      this.onThunder?.(distance / 343, distance);
    }
  }

  private buildPrecipitation(isSnow: boolean): Precipitation {
    const quad = new THREE.PlaneGeometry(2, 2);
    const geometry = new THREE.InstancedBufferGeometry();
    geometry.index = quad.index;
    geometry.setAttribute('position', quad.getAttribute('position'));
    const seeds = Float32Array.from({ length: this.options.maxDrops * 3 }, Math.random);
    geometry.setAttribute('seed', new THREE.InstancedBufferAttribute(seeds, 3));
    const material = new THREE.ShaderMaterial({
      uniforms: {
        uBox: { value: new THREE.Vector3(30, 24, 30) },
        uOffset: { value: new THREE.Vector3() },
        uVelocity: { value: new THREE.Vector3(0, -1, 0) },
        uTime: this.uniforms.uTime,
        uBright: { value: 1 },
      },
      defines: isSnow ? { SNOW: 1 } : {},
      vertexShader: DROP_VERTEX,
      fragmentShader: DROP_FRAGMENT,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    return new THREE.Mesh(geometry, material);
  }

  private updatePrecipitation(
    mesh: Precipitation,
    amount: number,
    fall: number,
    wind: number,
    dt: number,
    bright: number
  ): void {
    const u = mesh.material.uniforms;
    const velocity = u.uVelocity.value as THREE.Vector3;
    const offset = u.uOffset.value as THREE.Vector3;
    const box = u.uBox.value as THREE.Vector3;
    velocity.set(wind, -fall, wind * 0.35);
    offset.addScaledVector(velocity, dt);
    offset.set(offset.x % box.x, offset.y % box.y, offset.z % box.z);
    u.uBright.value = bright;
    mesh.geometry.instanceCount = Math.floor(this.options.maxDrops * amount);
    mesh.visible = mesh.geometry.instanceCount > 0;
  }

  private updateSurfaces(dt: number, day: number, eye: THREE.Vector3): void {
    const s = this.state;
    const drying = (0.3 + day) * (1 - s.rain) * dt;
    this.wetness = THREE.MathUtils.clamp(this.wetness + (s.rain * dt) / 30 - drying / 180, 0, 1);
    const melting = (0.1 + day + s.rain * 3) * (1 - s.snow) * dt;
    this.snowCover = THREE.MathUtils.clamp(this.snowCover + (s.snow * dt) / 90 - melting / 240, 0, 1);

    if (!this.water || !this.waterColors) return;
    const [deep, scatter, baseDeep, baseScatter] = this.waterColors;
    const level = THREE.MathUtils.lerp(0.05, 1, day) * (1 - 0.4 * s.storm);
    deep.copy(baseDeep).multiplyScalar(level);
    scatter.copy(baseScatter).multiplyScalar(level);
    if (Math.random() < s.rain) {
      this.water.addDrop?.(eye.x + (Math.random() - 0.5) * 30, eye.z + (Math.random() - 0.5) * 30, 0.5, -0.03);
    }
  }
}
