// Three.js WebGL 3D 물리 주사위 (2D 보드 오버레이용)
// - RoundedBoxGeometry(5 segments, bevel 0.18): 모서리 갈라짐 없는 진짜 3D 라운드 주사위
// - 120Hz 쿨롱 마찰 + 미끄럼-구름 토크(ω = v/R) 사전 시뮬레이션: 보드판 위에서 얼음처럼 미끄러지지 않고 자연스럽게 멈춤
// - 0프레임부터 최종 윗면과 눈금을 정확히 매핑하여 낙하 중 스포일러·눈금 불일치 원천 차단
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { land } from './sound.ts';

export type DiceTheme = 'dark' | 'light';

// Three.js BoxGeometry / RoundedBoxGeometry material group order:
// 0: +X (right), 1: -X (left), 2: +Y (top), 3: -Y (bottom), 4: +Z (front), 5: -Z (back)
const LOCAL_NORMALS = [
  new THREE.Vector3(1, 0, 0),
  new THREE.Vector3(-1, 0, 0),
  new THREE.Vector3(0, 1, 0),
  new THREE.Vector3(0, -1, 0),
  new THREE.Vector3(0, 0, 1),
  new THREE.Vector3(0, 0, -1),
];
const OPPOSITE_IDX = [1, 0, 3, 2, 5, 4];

const PIP_COORDS: Record<number, [number, number][]> = {
  1: [[0.5, 0.5]],
  2: [[0.27, 0.27], [0.73, 0.73]],
  3: [[0.26, 0.26], [0.5, 0.5], [0.74, 0.74]],
  4: [[0.27, 0.27], [0.73, 0.27], [0.27, 0.73], [0.73, 0.73]],
  5: [[0.26, 0.26], [0.74, 0.26], [0.5, 0.5], [0.26, 0.74], [0.74, 0.74]],
  6: [[0.27, 0.24], [0.73, 0.24], [0.27, 0.5], [0.73, 0.5], [0.27, 0.76], [0.73, 0.76]],
};

const texCache = new Map<string, THREE.CanvasTexture>();

function makeFaceTexture(val: number, theme: DiceTheme): THREE.CanvasTexture {
  const key = `${theme}-${val}`;
  const cached = texCache.get(key);
  if (cached) return cached;

  const size = 512;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;

  const isDark = theme === 'dark';
  const grad = ctx.createRadialGradient(size * 0.44, size * 0.42, size * 0.08, size * 0.5, size * 0.5, size * 0.74);
  if (isDark) {
    grad.addColorStop(0, '#2c3935');
    grad.addColorStop(0.72, '#1f2826');
    grad.addColorStop(1, '#141b19');
  } else {
    grad.addColorStop(0, '#fffdf8');
    grad.addColorStop(0.74, '#f6efe2');
    grad.addColorStop(1, '#e4d8c4');
  }
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  ctx.strokeStyle = isDark ? 'rgba(122, 216, 178, 0.36)' : 'rgba(74, 61, 58, 0.16)';
  ctx.lineWidth = 8;
  ctx.beginPath();
  ctx.roundRect(42, 42, size - 84, size - 84, 44);
  ctx.stroke();

  const isAccent = val === 1 || val === 6;
  const r = val === 1 ? 56 : 41;
  for (const [nx, ny] of PIP_COORDS[val]) {
    const cx = nx * size;
    const cy = ny * size;

    ctx.beginPath();
    ctx.arc(cx + 2.5, cy + 3.5, r + 3, 0, Math.PI * 2);
    ctx.fillStyle = isDark ? 'rgba(255,255,255,0.11)' : 'rgba(255,255,255,0.86)';
    ctx.fill();

    const pg = ctx.createRadialGradient(cx - r * 0.22, cy - r * 0.25, r * 0.12, cx, cy, r);
    if (isDark) {
      if (isAccent) {
        pg.addColorStop(0, '#a6f2d3');
        pg.addColorStop(0.66, '#7ad8b2');
        pg.addColorStop(1, '#398868');
      } else {
        pg.addColorStop(0, '#ffffff');
        pg.addColorStop(0.72, '#eaf2ee');
        pg.addColorStop(1, '#a8bbb3');
      }
    } else {
      if (isAccent) {
        pg.addColorStop(0, '#e36e82');
        pg.addColorStop(0.68, '#c24a5e');
        pg.addColorStop(1, '#842436');
      } else {
        pg.addColorStop(0, '#4c413e');
        pg.addColorStop(0.7, '#352d2b');
        pg.addColorStop(1, '#1a1514');
      }
    }
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fillStyle = pg;
    ctx.fill();

    ctx.strokeStyle = isDark ? 'rgba(0,0,0,0.42)' : 'rgba(0,0,0,0.28)';
    ctx.lineWidth = 4;
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  texCache.set(key, tex);
  return tex;
}

function buildMappedMaterials(targetVal: number, topGroupIdx: number, theme: DiceTheme): THREE.MeshStandardMaterial[] {
  const opp = OPPOSITE_IDX[topGroupIdx];
  const rest = [0, 1, 2, 3, 4, 5].filter((i) => i !== topGroupIdx && i !== opp);
  const [a, b] = [1, 2, 3].filter((x) => x !== targetVal && x !== 7 - targetVal);

  const faceVals = new Array<number>(6);
  faceVals[topGroupIdx] = targetVal;
  faceVals[opp] = 7 - targetVal;
  const p1 = rest[0];
  faceVals[p1] = a;
  faceVals[OPPOSITE_IDX[p1]] = 7 - a;
  const p2 = rest.find((i) => i !== p1 && i !== OPPOSITE_IDX[p1])!;
  faceVals[p2] = b;
  faceVals[OPPOSITE_IDX[p2]] = 7 - b;

  const isDark = theme === 'dark';
  return faceVals.map(
    (v) =>
      new THREE.MeshStandardMaterial({
        map: makeFaceTexture(v, theme),
        roughness: isDark ? 0.28 : 0.22,
        metalness: isDark ? 0.12 : 0.04,
      })
  );
}

interface FramePose {
  pos: [number, number, number];
  quat: [number, number, number, number];
}

const WORLD_UP = new THREE.Vector3(0, 1, 0);

function findUpFaceIndex(q: THREE.Quaternion): number {
  let best = 2;
  let bestDot = -2;
  const tmp = new THREE.Vector3();
  for (let i = 0; i < 6; i++) {
    tmp.copy(LOCAL_NORMALS[i]).applyQuaternion(q);
    if (tmp.y > bestDot) {
      bestDot = tmp.y;
      best = i;
    }
  }
  return best;
}

function alignFlatQuaternion(q: THREE.Quaternion): { target: THREE.Quaternion; upIdx: number } {
  const upIdx = findUpFaceIndex(q);
  const curUp = LOCAL_NORMALS[upIdx].clone().applyQuaternion(q).normalize();
  const corr = new THREE.Quaternion().setFromUnitVectors(curUp, WORLD_UP);
  const target = corr.multiply(q).normalize();
  return { target, upIdx };
}

interface WallHit {
  sec: number;
  side: 'left' | 'right' | 'top' | 'bottom';
  ratio: number; // 0..1 along that screen edge
  strength: number;
}

function preSimulateBodies(
  count: number,
  wallX: number,
  wallZMin: number,
  wallZMax: number,
  power: number,
  portrait: boolean
) {
  const DIE_SIZE = portrait ? 1.02 : 1.18;
  const HALF = DIE_SIZE / 2;
  const G = -36;
  const REST = 0.48;
  const WALL_REST = portrait ? 0.78 : 0.68;
  const dt = 1 / 120;

  const jx = (Math.random() - 0.5) * 0.8;
  const jz = (Math.random() - 0.5) * 0.7;
  // 모바일 세로 화면: 대각선 뱅크샷으로 화면 좌·우 가장자리에 시원하게 부딪혀 튕겨 들어오도록!
  const throwDir = Math.random() < 0.5 ? 1 : -1;

  const bodies = Array.from({ length: count }, (_, idx) => {
    const sign = count === 1 ? throwDir : idx === 0 ? -1 : 1;
    const q = new THREE.Quaternion().setFromEuler(
      new THREE.Euler(Math.random() * Math.PI * 2, Math.random() * Math.PI * 2, Math.random() * Math.PI * 2)
    );
    if (portrait) {
      const startSide = count === 1 ? -throwDir : (idx === 0 ? -throwDir : throwDir);
      return {
        pos: new THREE.Vector3(
          startSide * Math.min(wallX * 0.72, 1.35) + jx * 0.2,
          4.1 + power * 1.65 + idx * 0.45,
          wallZMin * 0.62 + idx * 0.45
        ),
        vel: new THREE.Vector3(
          -startSide * (6.8 + power * 3.4 + idx * 0.9) + jx * 0.6,
          -1.1,
          3.4 + power * 1.8 + jz * 0.6
        ),
        angVel: new THREE.Vector3(12 + power * 5 + idx * 2.2, -startSide * (9 + power * 4), startSide * (10 + power * 4)),
        quat: q,
        targetQuat: null as THREE.Quaternion | null,
        upIdx: 2,
      };
    }
    return {
      pos: new THREE.Vector3(
        (count === 1 ? sign * 0.85 : sign * Math.min(wallX * 0.68, 1.7 + power * 0.85)) + jx * 0.35,
        4.2 + power * 1.85 + idx * 0.5,
        wallZMin * 0.68 + idx * 0.32
      ),
      vel: new THREE.Vector3(
        (count === 1 ? -sign * (1.8 + power * 1.0) : -sign * (2.6 + power * 1.45)) + jx,
        -1.2,
        3.2 + power * 1.7 + jz
      ),
      angVel: new THREE.Vector3(11 + power * 5 + idx * 2.5, sign * (8 + power * 4), -sign * (9 + power * 4)),
      quat: q,
      targetQuat: null as THREE.Quaternion | null,
      upIdx: 2,
    };
  });

  const frames: FramePose[][] = [];
  const impactTimes: number[] = [];
  const wallHits: WallHit[] = [];
  const axis = new THREE.Vector3();
  const dq = new THREE.Quaternion();
  const minDist = DIE_SIZE * 1.12;
  const maxSteps = portrait ? 235 : 195;

  const recordWall = (s: number, side: WallHit['side'], ratio: number, speed: number) => {
    if (speed < 1.15) return;
    const sec = s * dt;
    wallHits.push({ sec, side, ratio: Math.max(0.12, Math.min(0.88, ratio)), strength: Math.min(1, speed / 9) });
    if (!impactTimes.length || sec - impactTimes[impactTimes.length - 1] > 0.065) {
      impactTimes.push(sec);
    }
  };

  for (let s = 0; s < maxSteps; s++) {
    for (const b of bodies) {
      b.vel.y += G * dt;
      b.pos.addScaledVector(b.vel, dt);

      if (b.pos.y < HALF) {
        b.pos.y = HALF;
        if (Math.abs(b.vel.y) > 1.25) {
          const sec = s * dt;
          if (!impactTimes.length || sec - impactTimes[impactTimes.length - 1] > 0.08) {
            impactTimes.push(sec);
          }
          b.vel.y = -b.vel.y * REST;
          b.vel.x *= portrait ? 0.72 : 0.56;
          b.vel.z *= portrait ? 0.72 : 0.56;
          b.angVel.x = b.angVel.x * 0.42 + (b.vel.z / HALF) * 0.85;
          b.angVel.z = b.angVel.z * 0.42 - (b.vel.x / HALF) * 0.85;
          b.angVel.y *= 0.52;
        } else {
          b.vel.y = 0;
          const hSpeed = Math.hypot(b.vel.x, b.vel.z);
          const decel = (portrait ? 12.2 : 14.5) * dt;
          if (hSpeed <= decel) {
            b.vel.x = 0;
            b.vel.z = 0;
          } else {
            const scale = (hSpeed - decel) / hSpeed;
            b.vel.x *= scale;
            b.vel.z *= scale;
          }

          if (!b.targetQuat) {
            if (hSpeed > 0.75) {
              b.angVel.x = b.vel.z / HALF;
              b.angVel.z = -b.vel.x / HALF;
              b.angVel.y *= Math.pow(0.05, dt);
            } else {
              b.vel.x *= 0.35;
              b.vel.z *= 0.35;
              const aligned = alignFlatQuaternion(b.quat);
              b.targetQuat = aligned.target;
              b.upIdx = aligned.upIdx;
            }
          } else {
            b.vel.x *= Math.pow(0.0002, dt);
            b.vel.z *= Math.pow(0.0002, dt);
          }
        }
      }

      // 화면 가장자리 벽 충돌 & 뱅크샷 리바운드 (회전 킥 + 시각 림 플래시)
      const zSpan = Math.max(0.1, wallZMax - wallZMin);
      const xSpan = Math.max(0.1, wallX * 2);
      if (b.pos.x < -wallX) {
        const spd = Math.abs(b.vel.x);
        b.pos.x = -wallX;
        b.vel.x = spd * WALL_REST;
        b.angVel.z -= spd * 1.4;
        b.angVel.y += b.vel.z * 0.9;
        if (spd > 1.8) b.targetQuat = null;
        recordWall(s, 'left', (b.pos.z - wallZMin) / zSpan, spd);
      } else if (b.pos.x > wallX) {
        const spd = Math.abs(b.vel.x);
        b.pos.x = wallX;
        b.vel.x = -spd * WALL_REST;
        b.angVel.z += spd * 1.4;
        b.angVel.y -= b.vel.z * 0.9;
        if (spd > 1.8) b.targetQuat = null;
        recordWall(s, 'right', (b.pos.z - wallZMin) / zSpan, spd);
      }
      if (b.pos.z < wallZMin) {
        const spd = Math.abs(b.vel.z);
        b.pos.z = wallZMin;
        b.vel.z = spd * WALL_REST;
        b.angVel.x += spd * 1.4;
        if (spd > 1.8) b.targetQuat = null;
        recordWall(s, 'top', (b.pos.x + wallX) / xSpan, spd);
      } else if (b.pos.z > wallZMax) {
        const spd = Math.abs(b.vel.z);
        b.pos.z = wallZMax;
        b.vel.z = -spd * WALL_REST;
        b.angVel.x -= spd * 1.4;
        if (spd > 1.8) b.targetQuat = null;
        recordWall(s, 'bottom', (b.pos.x + wallX) / xSpan, spd);
      }

      if (!b.targetQuat) {
        const speed = b.angVel.length();
        if (speed > 0.001) {
          axis.copy(b.angVel).divideScalar(speed);
          dq.setFromAxisAngle(axis, speed * dt);
          b.quat.premultiply(dq).normalize();
        }
      } else {
        b.quat.slerp(b.targetQuat, Math.min(1, dt * 15));
      }
    }

    if (bodies.length === 2) {
      const dx = bodies[1].pos.x - bodies[0].pos.x;
      const dy = bodies[1].pos.y - bodies[0].pos.y;
      const dz = bodies[1].pos.z - bodies[0].pos.z;
      const dist = Math.hypot(dx, dy, dz);
      if (dist > 0.001 && dist < minDist) {
        const nx = dx / dist, nz = dz / dist;
        const ov = (minDist - dist) * 0.54;
        bodies[0].pos.x -= nx * ov; bodies[0].pos.z -= nz * ov;
        bodies[1].pos.x += nx * ov; bodies[1].pos.z += nz * ov;
        const sep = (bodies[1].vel.x - bodies[0].vel.x) * nx + (bodies[1].vel.z - bodies[0].vel.z) * nz;
        if (sep < 0) {
          const imp = -sep * 0.86;
          bodies[0].vel.x -= nx * imp; bodies[0].vel.z -= nz * imp;
          bodies[1].vel.x += nx * imp; bodies[1].vel.z += nz * imp;
        }
      }
    }

    frames.push(
      bodies.map((b) => ({
        pos: [b.pos.x, b.pos.y, b.pos.z],
        quat: [b.quat.x, b.quat.y, b.quat.z, b.quat.w],
      }))
    );

    const allStill = bodies.every(
      (b) =>
        b.targetQuat !== null &&
        Math.hypot(b.vel.x, b.vel.z) < 0.08 &&
        b.quat.angleTo(b.targetQuat) < 0.015
    );
    if (allStill && s > 64) break;
  }

  const finalUpIndices: number[] = [];
  const lastFrame: FramePose[] = bodies.map((b, idx) => {
    const aligned = b.targetQuat ? { target: b.targetQuat, upIdx: b.upIdx } : alignFlatQuaternion(b.quat);
    finalUpIndices[idx] = aligned.upIdx;
    return {
      pos: [b.pos.x, HALF, b.pos.z],
      quat: [aligned.target.x, aligned.target.y, aligned.target.z, aligned.target.w],
    };
  });
  frames.push(lastFrame);

  impactTimes.sort((a, b) => a - b);
  if (!impactTimes.length) impactTimes.push(0.32, 0.56);
  return { frames, finalUpIndices, impactTimes: impactTimes.slice(0, 6), wallHits, dieScale: DIE_SIZE / 1.18 };
}

class LiveDiceEngine {
  private host: HTMLElement;
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private geom: RoundedBoxGeometry;
  private meshes: THREE.Mesh[] = [];
  private raf = 0;
  private settleTimer = 0;
  private fadeTimer = 0;
  private wallTimers: number[] = [];
  private pendingResolve: (() => void) | null = null;
  private ro: ResizeObserver;

  constructor(host: HTMLElement) {
    this.host = host;
    this.scene = new THREE.Scene();

    const w = Math.max(1, host.clientWidth);
    const h = Math.max(1, host.clientHeight);
    this.camera = new THREE.PerspectiveCamera(32, w / h, 0.5, 45);
    this.camera.position.set(0, 14.8, 2.35);
    this.camera.lookAt(0, 0, 0.15);

    this.renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(w, h, false);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.12;
    this.renderer.domElement.className = 'dice3d-gl-canvas';
    this.renderer.domElement.style.cssText =
      'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;display:block;z-index:14;opacity:1;transition:opacity .28s ease;';
    host.appendChild(this.renderer.domElement);

    const hemi = new THREE.HemisphereLight(0xf6f9ff, 0x1a1f1e, 1.25);
    this.scene.add(hemi);

    const key = new THREE.DirectionalLight(0xfffaf0, 2.1);
    key.position.set(4.5, 13.5, 5.2);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.camera.near = 2;
    key.shadow.camera.far = 26;
    key.shadow.camera.left = -7;
    key.shadow.camera.right = 7;
    key.shadow.camera.top = 7;
    key.shadow.camera.bottom = -7;
    key.shadow.bias = -0.0008;
    key.shadow.radius = 3.5;
    this.scene.add(key);

    const rim = new THREE.DirectionalLight(0x88f5d0, 0.7);
    rim.position.set(-6, 7, -6);
    this.scene.add(rim);

    const floor = new THREE.Mesh(
      new THREE.PlaneGeometry(24, 24),
      new THREE.ShadowMaterial({ opacity: 0.45 })
    );
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    this.scene.add(floor);

    this.geom = new RoundedBoxGeometry(1.18, 1.18, 1.18, 5, 0.18);

    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(host);
  }

  attachTo(host: HTMLElement) {
    if (this.host === host && this.renderer.domElement.parentElement === host) return;
    this.ro.disconnect();
    this.host = host;
    host.appendChild(this.renderer.domElement);
    this.ro.observe(host);
    this.resize();
  }

  resize() {
    const w = Math.max(1, this.host.clientWidth);
    const h = Math.max(1, this.host.clientHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
    this.renderer.render(this.scene, this.camera);
  }

  clear() {
    cancelAnimationFrame(this.raf);
    clearTimeout(this.settleTimer);
    clearTimeout(this.fadeTimer);
    this.wallTimers.forEach((id) => clearTimeout(id));
    this.wallTimers = [];
    this.host.querySelectorAll('.dice-wall-hit').forEach((el) => el.remove());
    if (this.pendingResolve) {
      const r = this.pendingResolve;
      this.pendingResolve = null;
      r();
    }
    for (const m of this.meshes) {
      this.scene.remove(m);
      (m.material as THREE.Material[]).forEach((mat) => mat.dispose());
    }
    this.meshes = [];
    this.renderer.domElement.style.opacity = '0';
    this.renderer.render(this.scene, this.camera);
  }

  private flashWall(hit: WallHit) {
    const el = document.createElement('span');
    el.className = `dice-wall-hit s-${hit.side}`;
    if (hit.side === 'left' || hit.side === 'right') el.style.top = `${Math.round(hit.ratio * 100)}%`;
    else el.style.left = `${Math.round(hit.ratio * 100)}%`;
    el.style.setProperty('--str', hit.strength.toFixed(2));
    this.host.appendChild(el);
    if (hit.strength > 0.35) navigator.vibrate?.(12);
    el.addEventListener('animationend', () => el.remove(), { once: true });
    setTimeout(() => el.remove(), 450);
  }

  private spawnMeshes(vals: number[], upIndices: number[], theme: DiceTheme, scale = 1) {
    for (const m of this.meshes) {
      this.scene.remove(m);
      (m.material as THREE.Material[]).forEach((mat) => mat.dispose());
    }
    this.meshes = vals.map((v, idx) => {
      const mats = buildMappedMaterials(v, upIndices[idx], theme);
      const mesh = new THREE.Mesh(this.geom, mats);
      mesh.scale.setScalar(scale);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.scene.add(mesh);
      return mesh;
    });
  }

  private applyFrame(fr: FramePose[]) {
    for (let i = 0; i < this.meshes.length; i++) {
      const m = this.meshes[i];
      const f = fr[i];
      m.position.set(f.pos[0], f.pos[1], f.pos[2]);
      m.quaternion.set(f.quat[0], f.quat[1], f.quat[2], f.quat[3]);
    }
  }

  throwDice(dice: [number, number], power: number, theme: DiceTheme, fast: boolean): Promise<void> {
    this.clear();
    this.resize();
    this.renderer.domElement.style.opacity = '1';

    const vals = dice.filter((v) => v > 0);
    if (!vals.length) return Promise.resolve();

    // 현재 뷰포트 비율에서 카메라 시야의 정확한 바닥 경계 계산 (모바일 세로 화면은 가장자리 벽 뱅크샷!)
    const w = Math.max(1, this.host.clientWidth);
    const h = Math.max(1, this.host.clientHeight);
    const aspect = w / h;
    const portrait = aspect < 0.92 || matchMedia('(max-width: 639px)').matches;
    const dieHalf = (portrait ? 1.02 : 1.18) / 2;
    const camDist = Math.hypot(14.8, 2.35) - dieHalf;
    const visHalfZ = Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2)) * camDist;
    const visHalfX = visHalfZ * aspect;
    const wallX = Math.max(1.25, Math.min(portrait ? visHalfX - dieHalf - 0.06 : 3.25, visHalfX - dieHalf - 0.06));
    const wallZMin = -Math.max(1.8, Math.min(3.15, visHalfZ - dieHalf - 0.18));
    const wallZMax = Math.max(1.4, Math.min(2.75, visHalfZ - dieHalf - 0.35));

    const sim = preSimulateBodies(vals.length, wallX, wallZMin, wallZMax, power, portrait);
    this.spawnMeshes(vals, sim.finalUpIndices, theme, sim.dieScale);

    const scheduleFade = () => {
      this.fadeTimer = window.setTimeout(() => {
        this.renderer.domElement.style.opacity = '0';
        this.fadeTimer = window.setTimeout(() => {
          for (const m of this.meshes) {
            this.scene.remove(m);
            (m.material as THREE.Material[]).forEach((mat) => mat.dispose());
          }
          this.meshes = [];
          this.renderer.render(this.scene, this.camera);
        }, 300);
      }, 1550);
    };

    if (fast) {
      this.applyFrame(sim.frames[sim.frames.length - 1]);
      this.renderer.render(this.scene, this.camera);
      land([0.04]);
      scheduleFade();
      return new Promise<void>((resolve) => {
        this.pendingResolve = resolve;
        this.settleTimer = window.setTimeout(() => {
          this.pendingResolve = null;
          resolve();
        }, 120);
      });
    }

    const rawDurMs = (sim.frames.length / 120) * 1000;
    const totalDurMs = Math.max(540, rawDurMs);
    const scale = totalDurMs / rawDurMs;
    land(sim.impactTimes.map((s) => s * scale));
    // 가장자리 벽에 부딪히는 순간 시각 임팩트 림 플래시 + 미세 햅틱 예약
    for (const hit of sim.wallHits) {
      const tid = window.setTimeout(() => this.flashWall(hit), Math.max(0, Math.round(hit.sec * 1000 * scale)));
      this.wallTimers.push(tid);
    }

    return new Promise<void>((resolve) => {
      this.pendingResolve = resolve;
      let startT: number | null = null;
      const tick = (now: number) => {
        if (startT === null) startT = now;
        const t = Math.max(0, Math.min(1, (now - startT) / totalDurMs));
        const fi = Math.min(sim.frames.length - 1, Math.floor(t * (sim.frames.length - 1)));
        this.applyFrame(sim.frames[fi]);
        this.renderer.render(this.scene, this.camera);
        if (t < 1) {
          this.raf = requestAnimationFrame(tick);
        } else {
          this.settleTimer = window.setTimeout(() => {
            this.pendingResolve = null;
            resolve();
            scheduleFade();
          }, 180);
        }
      };
      this.raf = requestAnimationFrame(tick);
    });
  }
}

let engine: LiveDiceEngine | null = null;

export function currentDiceTheme(): DiceTheme {
  const explicit = document.documentElement.dataset.theme;
  if (explicit === 'light' || explicit === 'dark') return explicit;
  return window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
}

export function isFastDiceMode(): boolean {
  try {
    return localStorage.getItem('wd_dicemode') === 'fast';
  } catch {
    return false;
  }
}

export function throwDiceGL(host: HTMLElement, dice: [number, number], power: number): Promise<void> {
  if (!engine) engine = new LiveDiceEngine(host);
  else engine.attachTo(host);
  return engine.throwDice(dice, power, currentDiceTheme(), isFastDiceMode());
}

export function clearDiceGL() {
  engine?.clear();
}
