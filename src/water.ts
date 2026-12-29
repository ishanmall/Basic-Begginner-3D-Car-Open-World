import * as THREE from 'three';

export interface WaterOptions {
  windSpeed?: number;
  windAngle?: number;
  choppiness?: number;
  depth?: number;
  radius?: number;
  rippleSize?: number;
  sunDirection?: THREE.Vector3;
  deepColor?: THREE.Color;
  scatterColor?: THREE.Color;
}

const G = 9.81;
const WAVES = 12;
const SIM = 128;
const STEP = 1 / 60;

const SKY = `
uniform vec3 uSun;
vec3 skyColor(vec3 r) {
  float y = max(r.y, 0.0);
  vec3 c = mix(vec3(0.55, 0.68, 0.78), vec3(0.06, 0.22, 0.52), pow(y, 0.45));
  float s = max(dot(r, uSun), 0.0);
  return c + vec3(1.0, 0.75, 0.45) * pow(s, 64.0) * 0.25 + vec3(20.0, 16.0, 11.0) * pow(s, 3000.0);
}
`;

const WAVE_UNIFORMS = `
uniform vec4 uWave[${WAVES}];
uniform vec2 uPhase[${WAVES}];
uniform float uTime, uChop, uRippleSize;
uniform sampler2D uRipple;
float rippleAt(vec2 p) {
  vec2 uv = p / uRippleSize + 0.5;
  if (any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) return 0.0;
  return texture2D(uRipple, uv).r;
}
`;

const SEA_VERTEX = `
${WAVE_UNIFORMS}
attribute float spacing;
varying vec3 vWorld;
varying vec2 vBase;
void main() {
  vec3 p = (modelMatrix * vec4(position, 1.0)).xyz;
  vBase = p.xz;
  for (int i = 0; i < ${WAVES}; i++) {
    vec4 w = uWave[i];
    float fade = smoothstep(2.0, 4.0, 6.2831853 / (w.z * spacing));
    float t = w.z * dot(w.xy, vBase) - uPhase[i].x * uTime + uPhase[i].y;
    p.y += fade * w.w * cos(t);
    p.xz -= fade * uChop * w.w * w.xy * sin(t);
  }
  p.y += rippleAt(vBase);
  vWorld = p;
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
}
`;

const SEA_FRAGMENT = `
${WAVE_UNIFORMS}
${SKY}
uniform vec3 uDeep, uScatter;
uniform float uRadius;
varying vec3 vWorld;
varying vec2 vBase;

float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + 1.0), f.x), f.y);
}

void main() {
  float footprint = max(length(dFdx(vBase)), length(dFdy(vBase)));
  float jxx = 1.0, jzz = 1.0, jxz = 0.0, lost = 0.0, crest = 0.0;
  vec2 grad = vec2(0.0);
  for (int i = 0; i < ${WAVES}; i++) {
    vec4 w = uWave[i];
    float fade = smoothstep(2.0, 4.0, 6.2831853 / (w.z * max(footprint, 1e-4)));
    float t = w.z * dot(w.xy, vBase) - uPhase[i].x * uTime + uPhase[i].y;
    float ak = w.w * w.z;
    float c = cos(t) * ak * uChop * fade;
    grad -= w.xy * ak * sin(t) * fade;
    jxx -= w.x * w.x * c;
    jzz -= w.y * w.y * c;
    jxz -= w.x * w.y * c;
    lost += 0.5 * ak * ak * (1.0 - fade);
    crest += w.w * cos(t);
  }
  float e = uRippleSize / ${SIM}.0;
  grad.x += (rippleAt(vBase + vec2(e, 0.0)) - rippleAt(vBase - vec2(e, 0.0))) / (2.0 * e);
  grad.y += (rippleAt(vBase + vec2(0.0, e)) - rippleAt(vBase - vec2(0.0, e))) / (2.0 * e);

  vec3 tx = vec3(jxx, grad.x, jxz);
  vec3 tz = vec3(jxz, grad.y, jzz);
  vec3 n = normalize(cross(tz, tx));

  vec3 toEye = cameraPosition - vWorld;
  float dist = length(toEye);
  vec3 v = toEye / dist;
  vec3 color;

  if (!gl_FrontFacing) {
    vec3 down = -n;
    vec3 t = refract(-v, down, 1.333);
    float f = 1.0;
    if (dot(t, t) > 0.0) f = 0.02 + 0.98 * pow(1.0 - max(t.y, 0.0), 5.0);
    color = mix(dot(t, t) > 0.0 ? skyColor(t) : uDeep, uDeep, f);
    color = mix(uDeep, color, exp(-0.04 * dist));
  } else {
    float nv = max(dot(n, v), 0.001);
    float rough = clamp(sqrt(0.004 + lost), 0.06, 0.5);
    float fresnel = 0.02 + 0.98 * pow(1.0 - nv, 5.0 * exp(-2.69 * rough)) / (1.0 + 22.7 * pow(rough, 1.5));

    vec3 r = reflect(-v, n);
    r.y = abs(r.y);
    vec3 reflected = skyColor(normalize(r));

    float forward = pow(max(dot(-v, uSun), 0.0), 4.0);
    float height = clamp(crest * 0.5 + 0.5, 0.0, 1.5);
    vec3 body = uDeep + uScatter * height * (0.15 + forward) + uScatter * 0.12 * nv;
    color = mix(body, reflected, fresnel);

    vec3 h = normalize(v + uSun);
    float nh = max(dot(n, h), 0.0);
    float nl = max(dot(n, uSun), 0.0);
    float a2 = pow(rough, 4.0);
    float d = a2 / (3.14159265 * pow(nh * nh * (a2 - 1.0) + 1.0, 2.0));
    float k = rough * rough * 0.5;
    float vis = 0.25 / ((nv * (1.0 - k) + k) * (nl * (1.0 - k) + k));
    float fh = 0.02 + 0.98 * pow(1.0 - max(dot(v, h), 0.0), 5.0);
    color += vec3(5.0, 4.2, 3.2) * min(d * vis * fh * nl, 4.0);

    float jacobian = jxx * jzz - jxz * jxz;
    float grain = noise(vBase * 1.7 + uTime * 0.3) * 0.65 + noise(vBase * 6.0 - uTime * 0.5) * 0.35;
    float foam = smoothstep(0.65, 0.25, jacobian) * smoothstep(0.3, 0.75, grain);
    color = mix(color, vec3(0.75, 0.8, 0.82) * (0.45 + 0.55 * nl), foam);

    vec3 horizon = skyColor(normalize(vec3(-v.x, 0.0, -v.z)));
    color = mix(color, horizon, smoothstep(uRadius * 0.25, uRadius * 0.85, dist));
  }

  gl_FragColor = vec4(color, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

const SKY_VERTEX = `
varying vec3 vDir;
void main() {
  vDir = position;
  gl_Position = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0);
  gl_Position.z = gl_Position.w;
}
`;

const SKY_FRAGMENT = `
${SKY}
varying vec3 vDir;
void main() {
  gl_FragColor = vec4(skyColor(normalize(vDir)), 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

const SIM_VERTEX = `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const SIM_FRAGMENT = `
uniform sampler2D tInput;
uniform vec2 uCenter;
uniform float uRadius, uStrength;
uniform int uMode;
varying vec2 vUv;
void main() {
  vec4 s = texture2D(tInput, vUv);
  if (uMode == 1) {
    float d = max(0.0, 1.0 - distance(vUv, uCenter) / uRadius);
    s.r += (0.5 - 0.5 * cos(d * 3.14159265)) * uStrength;
  } else {
    vec2 e = vec2(1.0 / ${SIM}.0, 0.0);
    float avg = 0.25 * (texture2D(tInput, vUv + e.xy).r + texture2D(tInput, vUv - e.xy).r
      + texture2D(tInput, vUv + e.yx).r + texture2D(tInput, vUv - e.yx).r);
    s.g = (s.g + (avg - s.r) * 1.9) * 0.994;
    float edge = min(min(vUv.x, 1.0 - vUv.x), min(vUv.y, 1.0 - vUv.y));
    float sponge = mix(0.9, 1.0, smoothstep(0.0, 0.08, edge));
    s.g *= sponge;
    s.r = (s.r + s.g) * sponge * 0.999;
  }
  gl_FragColor = s;
}
`;

interface Wave {
  x: number;
  z: number;
  k: number;
  a: number;
  omega: number;
  phase: number;
}

function wavenumber(omega: number, depth: number): number {
  let k = Math.max((omega * omega) / G, omega / Math.sqrt(G * depth));
  for (let i = 0; i < 8; i++) {
    const t = Math.tanh(k * depth);
    const f = G * k * t - omega * omega;
    const df = G * t + G * k * depth * (1 - t * t);
    k -= f / df;
  }
  return k;
}

function buildSpectrum(windSpeed: number, windAngle: number, depth: number): Wave[] {
  let seed = 1337;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const peak = (0.877 * G) / windSpeed;
  const low = peak * 0.7;
  const ratio = Math.pow(8 / 0.7, 1 / WAVES);
  return Array.from({ length: WAVES }, (_, i) => {
    const from = low * Math.pow(ratio, i);
    const to = from * ratio;
    const omega = from + (to - from) * random();
    const s = ((0.0081 * G * G) / omega ** 5) * Math.exp(-0.74 * (G / (windSpeed * omega)) ** 4);
    const angle = windAngle + (random() + random() + random() - 1.5) * 1.1;
    return {
      x: Math.cos(angle),
      z: Math.sin(angle),
      k: wavenumber(omega, depth),
      a: Math.sqrt(2 * s * (to - from)),
      omega,
      phase: random() * Math.PI * 2,
    };
  });
}

function buildDisc(radius: number, rings = 80, sectors = 110): THREE.BufferGeometry {
  const positions: number[] = [0, 0, 0];
  const spacing: number[] = [0.3];
  const indices: number[] = [];
  const growth = Math.log(radius / 0.3 + 1);
  for (let i = 1; i <= rings; i++) {
    const r = 0.3 * (Math.exp((growth * i) / rings) - 1);
    const cell = Math.max((2 * Math.PI * r) / sectors, ((r + 0.3) * growth) / rings);
    for (let j = 0; j < sectors; j++) {
      const a = (j / sectors) * Math.PI * 2;
      positions.push(Math.cos(a) * r, 0, Math.sin(a) * r);
      spacing.push(cell);
    }
  }
  const id = (ring: number, j: number) => 1 + (ring - 1) * sectors + (j % sectors);
  for (let j = 0; j < sectors; j++) indices.push(0, id(1, j + 1), id(1, j));
  for (let i = 1; i < rings; i++) {
    for (let j = 0; j < sectors; j++) {
      indices.push(id(i, j), id(i, j + 1), id(i + 1, j));
      indices.push(id(i, j + 1), id(i + 1, j + 1), id(i + 1, j));
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('spacing', new THREE.Float32BufferAttribute(spacing, 1));
  geometry.setIndex(indices);
  return geometry;
}

export class Water extends THREE.Group {
  private readonly waves: Wave[];
  private readonly chop: number;
  private readonly rippleSize: number;
  private readonly sea: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private readonly sky: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private read: THREE.WebGLRenderTarget;
  private write: THREE.WebGLRenderTarget;
  private readonly simScene = new THREE.Scene();
  private readonly simCamera = new THREE.Camera();
  private readonly simMaterial: THREE.ShaderMaterial;
  private readonly simQuad: THREE.Mesh;
  private readonly eyeScratch = new THREE.Vector3();
  private readonly dispScratch = new THREE.Vector3();
  private time = 0;
  private pending = 0;
  private rippleActive = 0;

  constructor(private readonly renderer: THREE.WebGLRenderer, options: WaterOptions = {}) {
    super();
    const {
      windSpeed = 9,
      windAngle = 0.6,
      choppiness = 0.9,
      depth = 80,
      radius = 4000,
      rippleSize = 64,
      sunDirection = new THREE.Vector3(0.4, 0.35, -0.85),
      deepColor = new THREE.Color(0.003, 0.025, 0.045),
      scatterColor = new THREE.Color(0.0, 0.16, 0.14),
    } = options;

    this.waves = buildSpectrum(windSpeed, windAngle, depth);
    const steepness = this.waves.reduce((sum, w) => sum + w.a * w.k, 0);
    this.chop = Math.min(choppiness, 1 / steepness);
    this.rippleSize = rippleSize;

    const targetOptions = { type: THREE.HalfFloatType, depthBuffer: false };
    this.read = new THREE.WebGLRenderTarget(SIM, SIM, targetOptions);
    this.write = new THREE.WebGLRenderTarget(SIM, SIM, targetOptions);

    this.simMaterial = new THREE.ShaderMaterial({
      vertexShader: SIM_VERTEX,
      fragmentShader: SIM_FRAGMENT,
      uniforms: {
        tInput: { value: null },
        uCenter: { value: new THREE.Vector2() },
        uRadius: { value: 0 },
        uStrength: { value: 0 },
        uMode: { value: 0 },
      },
      depthTest: false,
    });
    this.simQuad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.simMaterial);
    this.simQuad.frustumCulled = false;
    this.simScene.add(this.simQuad);

    const uSun = { value: sunDirection.clone().normalize() };

    this.sea = new THREE.Mesh(
      buildDisc(radius),
      new THREE.ShaderMaterial({
        vertexShader: SEA_VERTEX,
        fragmentShader: SEA_FRAGMENT,
        side: THREE.DoubleSide,
        uniforms: {
          uSun,
          uTime: { value: 0 },
          uChop: { value: this.chop },
          uRadius: { value: radius },
          uRippleSize: { value: rippleSize },
          uRipple: { value: this.read.texture },
          uDeep: { value: deepColor },
          uScatter: { value: scatterColor },
          uWave: { value: this.waves.map((w) => new THREE.Vector4(w.x, w.z, w.k, w.a)) },
          uPhase: { value: this.waves.map((w) => new THREE.Vector2(w.omega, w.phase)) },
        },
      })
    );
    this.sea.frustumCulled = false;

    this.sky = new THREE.Mesh(
      new THREE.SphereGeometry(1, 24, 12),
      new THREE.ShaderMaterial({
        vertexShader: SKY_VERTEX,
        fragmentShader: SKY_FRAGMENT,
        side: THREE.BackSide,
        depthWrite: false,
        uniforms: { uSun },
      })
    );
    this.sky.frustumCulled = false;
    this.sky.renderOrder = -1;

    this.add(this.sky, this.sea);
  }

  update(delta: number, camera: THREE.Camera): void {
    const dt = Math.min(delta, 0.1);
    this.time += dt;
    if (this.rippleActive > 0) {
      this.rippleActive -= dt;
      this.pending += dt;
      while (this.pending >= STEP) {
        this.simulate(0);
        this.pending -= STEP;
      }
    }
    camera.getWorldPosition(this.eyeScratch);
    this.sea.position.set(this.eyeScratch.x, 0, this.eyeScratch.z);
    this.sea.material.uniforms.uTime.value = this.time;
    this.sea.material.uniforms.uRipple.value = this.read.texture;
  }

  addDrop(x: number, z: number, radius = 1, strength = 0.15): void {
    this.rippleActive = 3.5;
    const uniforms = this.simMaterial.uniforms;
    uniforms.uCenter.value.set(x / this.rippleSize + 0.5, z / this.rippleSize + 0.5);
    uniforms.uRadius.value = radius / this.rippleSize;
    uniforms.uStrength.value = strength;
    this.simulate(1);
  }

  getHeight(x: number, z: number): number {
    let px = x;
    let pz = z;
    for (let i = 0; i < 4; i++) {
      const offset = this.displacement(px, pz);
      px = x - offset.x;
      pz = z - offset.z;
    }
    return this.displacement(px, pz).y;
  }

  dispose(): void {
    this.read.dispose();
    this.write.dispose();
    this.simMaterial.dispose();
    this.simQuad.geometry.dispose();
    for (const mesh of [this.sea, this.sky]) {
      mesh.geometry.dispose();
      mesh.material.dispose();
    }
  }

  private displacement(x: number, z: number): THREE.Vector3 {
    const out = this.dispScratch.set(0, 0, 0);
    for (const w of this.waves) {
      const t = w.k * (w.x * x + w.z * z) - w.omega * this.time + w.phase;
      const side = this.chop * w.a * Math.sin(t);
      out.x -= w.x * side;
      out.z -= w.z * side;
      out.y += w.a * Math.cos(t);
    }
    return out;
  }

  private simulate(mode: 0 | 1): void {
    const previous = this.renderer.getRenderTarget();
    this.simMaterial.uniforms.uMode.value = mode;
    this.simMaterial.uniforms.tInput.value = this.read.texture;
    this.renderer.setRenderTarget(this.write);
    this.renderer.render(this.simScene, this.simCamera);
    this.renderer.setRenderTarget(previous);
    [this.read, this.write] = [this.write, this.read];
  }
}
