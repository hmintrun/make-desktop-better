import React, { useEffect, useRef } from 'react';
import type {
  AtmosphereConfig,
  PomodoroPhase,
  ResolvedTheme,
  WeatherState,
  WorkspaceRuntimeState,
} from '../../lib/types';
import { getTargetCanvasFps } from '../../lib/eco';
import { parseAmbientRgb, type RgbColor } from '../widgets/SpotifyWidget';

export interface LivingAtmosphereCanvasProps {
  atmosphere: AtmosphereConfig;
  runtime: WorkspaceRuntimeState;
  weather: WeatherState | null;
  isPlaying: boolean;
  pomodoroRunning: boolean;
  pomodoroPhase: PomodoroPhase;
  ambientColor: string | null;
  theme: ResolvedTheme;
}

type WeatherMode = 'rain' | 'storm' | 'night' | 'day';

interface RainParticle {
  x: number;
  y: number;
  z: number;
  len: number;
  speed: number;
  alpha: number;
}

interface RippleRing {
  active: boolean;
  x: number;
  y: number;
  age: number;
  maxAge: number;
  maxRx: number;
  maxRy: number;
  alpha: number;
}

interface FireflyParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  phase: number;
  freq: number;
  warm: boolean;
}

interface DustParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  phase: number;
  alpha: number;
}

interface CursorRipple {
  active: boolean;
  x: number;
  y: number;
  age: number;
  maxAge: number;
  startR: number;
  endR: number;
  isClick: boolean;
}

interface AuroraBlobState {
  anchorX: number;
  anchorY: number;
  ampX: number;
  ampY: number;
  speedX: number;
  speedY: number;
  phase: number;
  radiusFrac: number;
  r: number;
  g: number;
  b: number;
}

const INTERNAL_DPR = 0.75;
const MAX_RAIN = 38;
const MAX_RAIN_RIPPLES = 12;
const MAX_FIREFLIES = 28;
const MAX_DUST = 22;
const MAX_CURSOR_RIPPLES = 14;

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function resolveWeatherMode(weather: WeatherState | null): {
  mode: WeatherMode;
  density: number;
  cloudy: boolean;
} {
  if (!weather) {
    const h = new Date().getHours();
    const isDay = h >= 6 && h < 18;
    return { mode: isDay ? 'day' : 'night', density: 0.75, cloudy: false };
  }

  const code = weather.weatherCode;
  const isStorm = code >= 95 && code <= 99;
  const isRain = (code >= 51 && code <= 67) || (code >= 80 && code <= 99);

  if (isStorm) {
    return { mode: 'storm', density: 1.0, cloudy: true };
  }
  if (isRain) {
    const drizzle = code >= 51 && code <= 57;
    const heavy = code === 65 || code === 67 || code === 82;
    return {
      mode: 'rain',
      density: drizzle ? 0.68 : heavy ? 1.0 : 0.86,
      cloudy: true,
    };
  }
  if (!weather.isDay) {
    return { mode: 'night', density: code === 0 ? 1.0 : 0.78, cloudy: code >= 3 };
  }
  return { mode: 'day', density: code <= 1 ? 1.0 : 0.72, cloudy: code >= 3 };
}

function getPomodoroPalette(phase: PomodoroPhase): [RgbColor, RgbColor, RgbColor, RgbColor] {
  if (phase === 'shortBreak') {
    return [
      { r: 52, g: 211, b: 153 },  // #34D399
      { r: 20, g: 184, b: 166 },  // #14B8A6
      { r: 110, g: 231, b: 183 }, // #6EE7B7
      { r: 45, g: 212, b: 191 },  // #2DD4BF
    ];
  }
  if (phase === 'longBreak') {
    return [
      { r: 167, g: 139, b: 250 }, // #A78BFA
      { r: 139, g: 92, b: 246 },  // #8B5CF6
      { r: 196, g: 181, b: 253 }, // #C4B5FD
      { r: 99, g: 102, b: 241 },  // #6366F1
    ];
  }
  return [
    { r: 56, g: 189, b: 248 },  // #38BDF8
    { r: 99, g: 102, b: 241 },  // #6366F1
    { r: 14, g: 165, b: 233 },  // #0EA5E9
    { r: 129, g: 140, b: 248 }, // #818CF8
  ];
}

function getTimeOfDayPalette(hour: number): [RgbColor, RgbColor, RgbColor, RgbColor] {
  if (hour >= 5 && hour < 9) {
    // Dawn
    return [
      { r: 253, g: 186, b: 116 },
      { r: 253, g: 164, b: 175 },
      { r: 125, g: 211, b: 252 },
      { r: 253, g: 230, b: 138 },
    ];
  }
  if (hour >= 9 && hour < 17) {
    // Daylight
    return [
      { r: 56, g: 189, b: 248 },
      { r: 253, g: 224, b: 142 },
      { r: 103, g: 232, b: 249 },
      { r: 245, g: 199, b: 146 },
    ];
  }
  if (hour >= 17 && hour < 20) {
    // Sunset
    return [
      { r: 251, g: 113, b: 133 },
      { r: 245, g: 158, b: 11 },
      { r: 167, g: 139, b: 250 },
      { r: 253, g: 186, b: 116 },
    ];
  }
  // Night
  return [
    { r: 99, g: 102, b: 241 },
    { r: 34, g: 211, b: 238 },
    { r: 139, g: 92, b: 246 },
    { r: 56, g: 189, b: 248 },
  ];
}

function getAmbientDerivedPalette(ambientColor: string): [RgbColor, RgbColor, RgbColor, RgbColor] {
  const base = parseAmbientRgb(ambientColor);
  return [
    base,
    {
      r: clamp(Math.round(base.r * 0.72 + 78), 0, 255),
      g: clamp(Math.round(base.g * 0.85 + 48), 0, 255),
      b: clamp(Math.round(base.b * 0.95 + 32), 0, 255),
    },
    {
      r: clamp(Math.round(base.g * 0.55 + base.r * 0.45), 0, 255),
      g: clamp(Math.round(base.b * 0.5 + base.g * 0.5), 0, 255),
      b: clamp(Math.round(base.r * 0.4 + base.b * 0.65), 0, 255),
    },
    {
      r: clamp(Math.round(base.r * 0.88 + 24), 0, 255),
      g: clamp(Math.round(base.g * 0.78 + 34), 0, 255),
      b: clamp(Math.round(base.b * 0.92 + 44), 0, 255),
    },
  ];
}

function resolveTargetAuroraPalette(
  isPlaying: boolean,
  ambientColor: string | null,
  pomodoroRunning: boolean,
  pomodoroPhase: PomodoroPhase,
): [RgbColor, RgbColor, RgbColor, RgbColor] {
  if (isPlaying && ambientColor) {
    return getAmbientDerivedPalette(ambientColor);
  }
  if (pomodoroRunning) {
    return getPomodoroPalette(pomodoroPhase);
  }
  return getTimeOfDayPalette(new Date().getHours());
}

interface ParticleSpriteSet {
  theme: ResolvedTheme;
  warmFirefly: HTMLCanvasElement | null;
  coolFirefly: HTMLCanvasElement | null;
  dust: HTMLCanvasElement | null;
}

function createGlowSprite(rgbStr: string, withWhiteCore: boolean): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  const size = 32;
  const half = size / 2;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const grad = ctx.createRadialGradient(half, half, 0, half, half, half);
  grad.addColorStop(0, `rgba(${rgbStr}, 0.72)`);
  grad.addColorStop(0.45, `rgba(${rgbStr}, 0.22)`);
  grad.addColorStop(1, `rgba(${rgbStr}, 0)`);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  if (withWhiteCore) {
    ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
    ctx.beginPath();
    ctx.arc(half, half, half * 0.14, 0, Math.PI * 2);
    ctx.fill();
  }
  return canvas;
}

function buildSpriteSet(theme: ResolvedTheme): ParticleSpriteSet {
  const isLight = theme === 'light';
  return {
    theme,
    warmFirefly: createGlowSprite(isLight ? '217, 155, 42' : '253, 230, 138', true),
    coolFirefly: createGlowSprite(isLight ? '99, 140, 212' : '224, 242, 254', true),
    dust: createGlowSprite(isLight ? '255, 251, 235' : '254, 243, 199', false),
  };
}

/**
 * Full-bleed Intel iGPU-optimized Living Atmosphere canvas behind desktop widgets.
 * Renders 3 toggleable ambient layers (edge aurora, live weather particles, glass cursor caustic ripples)
 * at 0.75 internal DPR with pre-rendered particle sprites, timeout+rAF pacing, and zero GPU cost when frozen/ultraLight.
 */
export const LivingAtmosphereCanvas = React.memo(function LivingAtmosphereCanvas({
  atmosphere,
  runtime,
  weather,
  isPlaying,
  pomodoroRunning,
  pomodoroPhase,
  ambientColor,
  theme,
}: LivingAtmosphereCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const spritesRef = useRef<ParticleSpriteSet | null>(null);

  const liveRef = useRef({
    atmosphere,
    runtime,
    weather,
    isPlaying,
    pomodoroRunning,
    pomodoroPhase,
    ambientColor,
    theme,
  });
  liveRef.current = {
    atmosphere,
    runtime,
    weather,
    isPlaying,
    pomodoroRunning,
    pomodoroPhase,
    ambientColor,
    theme,
  };

  if (!spritesRef.current || spritesRef.current.theme !== theme) {
    spritesRef.current = buildSpriteSet(theme);
  }

  // Persistent particle & aurora pools (zero GC pressure per frame)
  const blobsRef = useRef<AuroraBlobState[] | null>(null);
  const rainRef = useRef<RainParticle[] | null>(null);
  const rainRipplesRef = useRef<RippleRing[] | null>(null);
  const firefliesRef = useRef<FireflyParticle[] | null>(null);
  const dustRef = useRef<DustParticle[] | null>(null);
  const cursorRipplesRef = useRef<CursorRipple[] | null>(null);

  if (!blobsRef.current) {
    const initial = getTimeOfDayPalette(new Date().getHours());
    blobsRef.current = [
      {
        anchorX: 0.08,
        anchorY: 0.14,
        ampX: 0.07,
        ampY: 0.08,
        speedX: 0.11,
        speedY: 0.09,
        phase: 0.2,
        radiusFrac: 0.36,
        ...initial[0],
      },
      {
        anchorX: 0.92,
        anchorY: 0.16,
        ampX: 0.07,
        ampY: 0.09,
        speedX: 0.09,
        speedY: 0.12,
        phase: 1.9,
        radiusFrac: 0.38,
        ...initial[1],
      },
      {
        anchorX: 0.12,
        anchorY: 0.88,
        ampX: 0.09,
        ampY: 0.06,
        speedX: 0.08,
        speedY: 0.1,
        phase: 3.4,
        radiusFrac: 0.34,
        ...initial[2],
      },
      {
        anchorX: 0.88,
        anchorY: 0.86,
        ampX: 0.08,
        ampY: 0.07,
        speedX: 0.1,
        speedY: 0.08,
        phase: 5.1,
        radiusFrac: 0.35,
        ...initial[3],
      },
    ];
  }

  if (!rainRef.current) {
    rainRef.current = Array.from({ length: MAX_RAIN }, () => {
      const z = 0.45 + Math.random() * 0.55;
      return {
        x: Math.random(),
        y: Math.random(),
        z,
        len: 14 + z * 24,
        speed: 420 + z * 340,
        alpha: 0.18 + z * 0.36,
      };
    });
  }

  if (!rainRipplesRef.current) {
    rainRipplesRef.current = Array.from({ length: MAX_RAIN_RIPPLES }, () => ({
      active: false,
      x: 0,
      y: 0,
      age: 0,
      maxAge: 0.65,
      maxRx: 16,
      maxRy: 4,
      alpha: 0.3,
    }));
  }

  if (!firefliesRef.current) {
    firefliesRef.current = Array.from({ length: MAX_FIREFLIES }, (_, i) => ({
      x: Math.random(),
      y: 0.06 + Math.random() * 0.84,
      vx: (Math.random() - 0.5) * 0.008,
      vy: (Math.random() - 0.5) * 0.006,
      r: 1.2 + Math.random() * 2.1,
      phase: Math.random() * Math.PI * 2,
      freq: 0.9 + Math.random() * 1.4,
      warm: i % 3 === 0,
    }));
  }

  if (!dustRef.current) {
    dustRef.current = Array.from({ length: MAX_DUST }, () => ({
      x: Math.random(),
      y: Math.random(),
      vx: -0.004 - Math.random() * 0.005,
      vy: 0.003 + Math.random() * 0.005,
      r: 1.4 + Math.random() * 2.6,
      phase: Math.random() * Math.PI * 2,
      alpha: 0.22 + Math.random() * 0.35,
    }));
  }

  if (!cursorRipplesRef.current) {
    cursorRipplesRef.current = Array.from({ length: MAX_CURSOR_RIPPLES }, () => ({
      active: false,
      x: 0,
      y: 0,
      age: 0,
      maxAge: 0.75,
      startR: 6,
      endR: 64,
      isClick: false,
    }));
  }

  const targetFps = getTargetCanvasFps(runtime.effectivePerformanceMode, runtime.frozen);
  const cursorRippleAllowed =
    atmosphere.enabled &&
    atmosphere.cursorRipple &&
    runtime.studioEnabled &&
    !runtime.frozen &&
    runtime.effectivePerformanceMode !== 'ultraLight';

  const hasAnyLayer =
    atmosphere.enabled &&
    runtime.studioEnabled &&
    (atmosphere.ambientAurora || atmosphere.weatherParticles || cursorRippleAllowed);

  const shouldAnimate = targetFps > 0 && hasAnyLayer;

  // Passive window pointer listener for subtle expanding glass caustic ripples
  useEffect(() => {
    if (!cursorRippleAllowed || !shouldAnimate) return;

    let lastMoveX = -9999;
    let lastMoveY = -9999;
    let lastMoveTs = 0;
    let cursorPoolIdx = 0;

    const spawnRipple = (x: number, y: number, isClick: boolean) => {
      const pool = cursorRipplesRef.current;
      if (!pool) return;
      const slot = pool[cursorPoolIdx % pool.length];
      cursorPoolIdx = (cursorPoolIdx + 1) % pool.length;
      slot.active = true;
      slot.x = x;
      slot.y = y;
      slot.age = 0;
      slot.maxAge = isClick ? 0.85 : 0.65;
      slot.startR = isClick ? 8 : 6;
      slot.endR = isClick ? 86 : 52;
      slot.isClick = isClick;
    };

    const onPointerMove = (e: PointerEvent) => {
      const now = performance.now();
      if (now - lastMoveTs < 95) return;
      const dx = e.clientX - lastMoveX;
      const dy = e.clientY - lastMoveY;
      if (dx * dx + dy * dy < 58 * 58) return;
      lastMoveX = e.clientX;
      lastMoveY = e.clientY;
      lastMoveTs = now;
      spawnRipple(e.clientX, e.clientY, false);
    };

    const onPointerDown = (e: PointerEvent) => {
      spawnRipple(e.clientX, e.clientY, true);
    };

    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('pointerdown', onPointerDown, { passive: true });
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerdown', onPointerDown);
    };
  }, [cursorRippleAllowed, shouldAnimate]);

  // Main throttled animation loop (completely halts & clears canvas when targetFps === 0)
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const clearCanvas = () => {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    };

    if (!shouldAnimate) {
      clearCanvas();
      return;
    }

    let cssW = Math.max(320, canvas.clientWidth || window.innerWidth || 1280);
    let cssH = Math.max(240, canvas.clientHeight || window.innerHeight || 720);

    const syncSize = () => {
      cssW = Math.max(320, canvas.clientWidth || window.innerWidth || 1280);
      cssH = Math.max(240, canvas.clientHeight || window.innerHeight || 720);
      const nextW = Math.max(1, Math.round(cssW * INTERNAL_DPR));
      const nextH = Math.max(1, Math.round(cssH * INTERNAL_DPR));
      if (canvas.width !== nextW || canvas.height !== nextH) {
        canvas.width = nextW;
        canvas.height = nextH;
      }
    };

    syncSize();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(syncSize) : null;
    if (ro) ro.observe(canvas);
    window.addEventListener('resize', syncSize, { passive: true });

    let rafId = 0;
    let timerId = 0;
    let disposed = false;
    let lastDrawMs = 0;
    let rainRippleCursor = 0;
    const frameIntervalMs = 1000 / targetFps;

    const scheduleNext = (delayMs: number) => {
      if (disposed) return;
      if (delayMs > 4) {
        timerId = window.setTimeout(() => {
          timerId = 0;
          if (!disposed) {
            rafId = window.requestAnimationFrame(drawFrame);
          }
        }, delayMs);
      } else {
        rafId = window.requestAnimationFrame(drawFrame);
      }
    };

    const spawnRainRipple = (x: number, y: number) => {
      const pool = rainRipplesRef.current;
      if (!pool) return;
      const slot = pool[rainRippleCursor % pool.length];
      rainRippleCursor = (rainRippleCursor + 1) % pool.length;
      slot.active = true;
      slot.x = x;
      slot.y = y;
      slot.age = 0;
      slot.maxAge = 0.55 + Math.random() * 0.28;
      slot.maxRx = 14 + Math.random() * 14;
      slot.maxRy = 3.2 + Math.random() * 2.8;
      slot.alpha = 0.24 + Math.random() * 0.2;
    };

    const drawFrame = (nowMs: number) => {
      rafId = 0;
      if (disposed) return;

      if (lastDrawMs !== 0 && nowMs - lastDrawMs < frameIntervalMs * 0.85) {
        scheduleNext(Math.max(0, frameIntervalMs - (nowMs - lastDrawMs)));
        return;
      }

      const dt =
        lastDrawMs === 0 ? 1 / targetFps : clamp((nowMs - lastDrawMs) / 1000, 0.01, 0.12);
      lastDrawMs = nowMs;
      const tSec = nowMs * 0.001;

      const state = liveRef.current;
      const intensity = clamp(state.atmosphere.intensity, 0.25, 1.0);
      const isLight = state.theme === 'light';
      const sprites = spritesRef.current;

      ctx.setTransform(INTERNAL_DPR, 0, 0, INTERNAL_DPR, 0, 0);
      ctx.clearRect(0, 0, cssW, cssH);

      // LAYER 1: Ambient Edge Aurora Blobs
      if (state.atmosphere.ambientAurora && blobsRef.current) {
        const targetPalette = resolveTargetAuroraPalette(
          state.isPlaying,
          state.ambientColor,
          state.pomodoroRunning,
          state.pomodoroPhase,
        );
        const colorLerp = 1 - Math.exp(-2.1 * dt);
        const baseAlpha = (isLight ? 0.155 : 0.245) * intensity;
        const maxDim = Math.max(cssW, cssH);

        for (let i = 0; i < blobsRef.current.length; i += 1) {
          const blob = blobsRef.current[i];
          const tgt = targetPalette[i];
          blob.r += (tgt.r - blob.r) * colorLerp;
          blob.g += (tgt.g - blob.g) * colorLerp;
          blob.b += (tgt.b - blob.b) * colorLerp;

          const cx =
            (blob.anchorX + Math.sin(tSec * blob.speedX + blob.phase) * blob.ampX) * cssW;
          const cy =
            (blob.anchorY + Math.cos(tSec * blob.speedY + blob.phase * 1.3) * blob.ampY) * cssH;
          const radius = maxDim * blob.radiusFrac;

          const r = Math.round(blob.r);
          const g = Math.round(blob.g);
          const b = Math.round(blob.b);

          const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius);
          grad.addColorStop(0, `rgba(${r}, ${g}, ${b}, ${baseAlpha.toFixed(3)})`);
          grad.addColorStop(0.45, `rgba(${r}, ${g}, ${b}, ${(baseAlpha * 0.42).toFixed(3)})`);
          grad.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`);

          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.arc(cx, cy, radius, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      // LAYER 2: Live Weather Particles
      if (state.atmosphere.weatherParticles) {
        const wInfo = resolveWeatherMode(state.weather);

        if (wInfo.mode === 'rain' || wInfo.mode === 'storm') {
          const rainPool = rainRef.current!;
          const activeCount = Math.max(
            12,
            Math.min(MAX_RAIN, Math.round(MAX_RAIN * wInfo.density * (0.55 + 0.45 * intensity))),
          );
          const windSlope = wInfo.mode === 'storm' ? -0.24 : -0.15;
          const strokeRgb = isLight ? '71, 118, 168' : '186, 230, 253';

          ctx.lineCap = 'round';
          for (let i = 0; i < activeCount; i += 1) {
            const p = rainPool[i];
            const px = p.x * cssW;
            const py = p.y * cssH;

            const dy = p.speed * dt;
            const dx = dy * windSlope;
            const nextX = px + dx;
            const nextY = py + dy;

            const streakAlpha = p.alpha * intensity * (isLight ? 0.72 : 0.9);
            ctx.strokeStyle = `rgba(${strokeRgb}, ${streakAlpha.toFixed(3)})`;
            ctx.lineWidth = 0.8 + p.z * 0.85;
            ctx.beginPath();
            ctx.moveTo(px, py);
            ctx.lineTo(px + p.len * windSlope, py + p.len);
            ctx.stroke();

            if (nextY > cssH * 0.92 && Math.random() < 0.24) {
              spawnRainRipple(nextX, cssH - 8 - Math.random() * (cssH * 0.08));
            }

            if (nextY > cssH + p.len || nextX < -30) {
              p.x = Math.random() * 1.15;
              p.y = -0.06 - Math.random() * 0.14;
            } else {
              p.x = nextX / cssW;
              p.y = nextY / cssH;
            }
          }

          // Subtle rain ripple rings near bottom edge
          const ripples = rainRipplesRef.current!;
          for (let i = 0; i < ripples.length; i += 1) {
            const rp = ripples[i];
            if (!rp.active) continue;
            rp.age += dt;
            if (rp.age >= rp.maxAge) {
              rp.active = false;
              continue;
            }
            const prog = rp.age / rp.maxAge;
            const eased = 1 - Math.pow(1 - prog, 2.2);
            const alpha = (1 - prog) * rp.alpha * intensity * (isLight ? 0.75 : 0.95);
            ctx.strokeStyle = `rgba(${strokeRgb}, ${alpha.toFixed(3)})`;
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.ellipse(
              rp.x,
              rp.y,
              Math.max(1, rp.maxRx * eased),
              Math.max(0.6, rp.maxRy * eased),
              0,
              0,
              Math.PI * 2,
            );
            ctx.stroke();
          }
        } else if (wInfo.mode === 'night') {
          // Twinkling fireflies / stars
          const pool = firefliesRef.current!;
          const activeCount = Math.max(
            10,
            Math.min(
              MAX_FIREFLIES,
              Math.round(MAX_FIREFLIES * wInfo.density * (0.55 + 0.45 * intensity)),
            ),
          );

          for (let i = 0; i < activeCount; i += 1) {
            const f = pool[i];
            f.x += f.vx * dt + Math.sin(tSec * 0.55 + f.phase) * 0.0018 * dt;
            f.y += f.vy * dt + Math.cos(tSec * 0.48 + f.phase) * 0.0014 * dt;

            if (f.x < 0.02) f.x = 0.98;
            if (f.x > 0.98) f.x = 0.02;
            if (f.y < 0.04) f.y = 0.92;
            if (f.y > 0.94) f.y = 0.06;

            const twinkle = 0.35 + 0.65 * Math.pow(0.5 + 0.5 * Math.sin(tSec * f.freq + f.phase), 1.8);
            const alpha = twinkle * intensity * (isLight ? 0.52 : 0.85);
            const px = f.x * cssW;
            const py = f.y * cssH;
            const haloR = f.r * 5.2;
            const sprite = f.warm ? sprites?.warmFirefly : sprites?.coolFirefly;

            if (sprite) {
              ctx.globalAlpha = alpha;
              ctx.drawImage(sprite, px - haloR, py - haloR, haloR * 2, haloR * 2);
            }
          }
          ctx.globalAlpha = 1;
        } else {
          // Day: Soft sunbeam wash in top-right + floating sunlit dust motes
          const beamAlpha = (wInfo.cloudy ? 0.055 : 0.11) * intensity * (isLight ? 1.0 : 0.85);
          const sunX = cssW * 0.94;
          const sunY = -cssH * 0.04;
          const sunR = Math.max(cssW, cssH) * 0.58;
          const sunGrad = ctx.createRadialGradient(sunX, sunY, 0, sunX, sunY, sunR);
          sunGrad.addColorStop(0, `rgba(255, 247, 224, ${(beamAlpha * 1.45).toFixed(3)})`);
          sunGrad.addColorStop(0.38, `rgba(254, 240, 199, ${(beamAlpha * 0.62).toFixed(3)})`);
          sunGrad.addColorStop(1, 'rgba(254, 240, 199, 0)');
          ctx.fillStyle = sunGrad;
          ctx.fillRect(0, 0, cssW, cssH);

          // 2 delicate diagonal sunbeam shafts from top-right
          const sway = Math.sin(tSec * 0.22) * 28;
          ctx.save();
          for (let b = 0; b < 2; b += 1) {
            const topOffset = b === 0 ? 0.84 : 0.96;
            const spread = b === 0 ? 150 : 120;
            const beamGrad = ctx.createLinearGradient(
              cssW * topOffset,
              0,
              cssW * (topOffset - 0.34) + sway,
              cssH * 0.68,
            );
            beamGrad.addColorStop(0, `rgba(255, 251, 235, ${(beamAlpha * 0.85).toFixed(3)})`);
            beamGrad.addColorStop(1, 'rgba(255, 251, 235, 0)');
            ctx.fillStyle = beamGrad;
            ctx.beginPath();
            ctx.moveTo(cssW * topOffset - spread * 0.3, 0);
            ctx.lineTo(cssW * topOffset + spread * 0.55, 0);
            ctx.lineTo(cssW * (topOffset - 0.28) + sway + spread, cssH * 0.72);
            ctx.lineTo(cssW * (topOffset - 0.38) + sway - spread * 0.4, cssH * 0.64);
            ctx.closePath();
            ctx.fill();
          }
          ctx.restore();

          // Floating sunlit dust motes
          const pool = dustRef.current!;
          const activeCount = Math.max(
            8,
            Math.min(MAX_DUST, Math.round(MAX_DUST * wInfo.density * (0.55 + 0.45 * intensity))),
          );
          const dustSprite = sprites?.dust ?? null;

          for (let i = 0; i < activeCount; i += 1) {
            const d = pool[i];
            d.x += (d.vx + Math.sin(tSec * 0.35 + d.phase) * 0.0025) * dt;
            d.y += (d.vy + Math.cos(tSec * 0.28 + d.phase) * 0.002) * dt;

            if (d.x < -0.02) d.x = 1.02;
            if (d.x > 1.02) d.x = -0.02;
            if (d.y > 1.02) d.y = -0.02;
            if (d.y < -0.02) d.y = 1.02;

            const breathe = 0.45 + 0.55 * Math.sin(tSec * 0.75 + d.phase);
            const alpha = d.alpha * breathe * intensity * (isLight ? 0.85 : 0.72);
            const px = d.x * cssW;
            const py = d.y * cssH;
            const halo = d.r * 3.4;

            if (dustSprite) {
              ctx.globalAlpha = alpha / 0.72;
              ctx.drawImage(dustSprite, px - halo, py - halo, halo * 2, halo * 2);
            }
          }
          ctx.globalAlpha = 1;
        }
      }

      // LAYER 3: Expanding Glass Caustic Cursor Ripples
      if (
        state.atmosphere.cursorRipple &&
        state.runtime.effectivePerformanceMode !== 'ultraLight' &&
        cursorRipplesRef.current
      ) {
        const pool = cursorRipplesRef.current;
        for (let i = 0; i < pool.length; i += 1) {
          const rp = pool[i];
          if (!rp.active) continue;
          rp.age += dt;
          if (rp.age >= rp.maxAge) {
            rp.active = false;
            continue;
          }
          const prog = rp.age / rp.maxAge;
          const eased = 1 - Math.pow(1 - prog, 3);
          const radius = rp.startR + (rp.endR - rp.startR) * eased;
          const fade = Math.pow(1 - prog, 1.5) * intensity;
          const baseA = (rp.isClick ? 0.42 : 0.24) * fade;

          // Subtle caustic halo band
          ctx.strokeStyle = isLight
            ? `rgba(255, 255, 255, ${Math.min(0.65, baseA * 1.35).toFixed(3)})`
            : `rgba(255, 255, 255, ${Math.min(0.55, baseA).toFixed(3)})`;
          ctx.lineWidth = rp.isClick ? 1.8 * (1 - prog * 0.5) : 1.2 * (1 - prog * 0.4);
          ctx.beginPath();
          ctx.arc(rp.x, rp.y, radius, 0, Math.PI * 2);
          ctx.stroke();

          // Soft inner chromatic/specular rim for glass refraction feel
          if (rp.isClick && radius > 12) {
            ctx.strokeStyle = isLight
              ? `rgba(15, 23, 42, ${(baseA * 0.24).toFixed(3)})`
              : `rgba(186, 230, 253, ${(baseA * 0.55).toFixed(3)})`;
            ctx.lineWidth = 0.9;
            ctx.beginPath();
            ctx.arc(rp.x, rp.y, radius * 0.72, 0, Math.PI * 2);
            ctx.stroke();
          }
        }
      }

      const renderMs = performance.now() - nowMs;
      scheduleNext(Math.max(0, frameIntervalMs - Math.max(0, renderMs) - 2));
    };

    rafId = window.requestAnimationFrame(drawFrame);

    return () => {
      disposed = true;
      if (timerId) window.clearTimeout(timerId);
      if (rafId) window.cancelAnimationFrame(rafId);
      ro?.disconnect();
      window.removeEventListener('resize', syncSize);
      clearCanvas();
    };
  }, [shouldAnimate, targetFps]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="absolute inset-0 w-full h-full pointer-events-none select-none"
      style={{ zIndex: 0 }}
    />
  );
});
