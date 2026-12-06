import React, { useEffect, useRef } from 'react';
import type {
  AudioSpectrumState,
  HorizonAudioConfig,
  ResolvedTheme,
  WorkspaceRuntimeState,
} from '../../lib/types';
import { getTargetCanvasFps } from '../../lib/eco';
import { parseAmbientRgb, type RgbColor } from '../widgets/SpotifyWidget';

export interface HorizonAudioVisualizerProps {
  horizonAudio: HorizonAudioConfig;
  runtime: WorkspaceRuntimeState;
  isPlaying: boolean;
  subscribeAudio: (cb: (data: AudioSpectrumState) => void) => () => void;
  ambientColor: string | null;
  theme: ResolvedTheme;
  dockEnabled: boolean;
}

const INTERNAL_DPR = 0.75;
const CANVAS_HEIGHT = 128;
const BAR_COUNT = 32;
const HALF_BARS = BAR_COUNT / 2;
const RIBBON_HALF_POINTS = 16;
const IDLE_STOP_MS = 2000;

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function brightenRgb(rgb: RgbColor, boost: number): RgbColor {
  return {
    r: clamp(Math.round(rgb.r + boost), 0, 255),
    g: clamp(Math.round(rgb.g + boost), 0, 255),
    b: clamp(Math.round(rgb.b + boost), 0, 255),
  };
}

function shiftAccentRgb(rgb: RgbColor): RgbColor {
  return {
    r: clamp(Math.round(rgb.r * 0.68 + rgb.b * 0.36 + 18), 0, 255),
    g: clamp(Math.round(rgb.g * 0.78 + rgb.r * 0.24 + 22), 0, 255),
    b: clamp(Math.round(rgb.b * 0.72 + rgb.g * 0.32 + 34), 0, 255),
  };
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rad = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}

/**
 * Full-width bottom-edge Liquid Glass audio visualizer subscribing directly via ref callbacks
 * (zero React re-renders per frame). Completely halts rAF when idle >2s, frozen, disabled, or ultraLight.
 */
export const HorizonAudioVisualizer = React.memo(function HorizonAudioVisualizer({
  horizonAudio,
  runtime,
  isPlaying,
  subscribeAudio,
  ambientColor,
  theme,
  dockEnabled,
}: HorizonAudioVisualizerProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rawBandsRef = useRef<number[]>([]);
  const smoothedRef = useRef<Float32Array>(new Float32Array(HALF_BARS));
  const peaksRef = useRef<Float32Array>(new Float32Array(HALF_BARS));
  const envelopeRef = useRef<number>(0);
  const notPlayingSinceRef = useRef<number | null>(
    isPlaying ? null : performance.now() - IDLE_STOP_MS - 100,
  );
  const wakeRef = useRef<() => void>(() => {});

  const liveRef = useRef({
    horizonAudio,
    runtime,
    isPlaying,
    rgb: parseAmbientRgb(ambientColor),
    theme,
  });

  liveRef.current = {
    horizonAudio,
    runtime,
    isPlaying,
    rgb: parseAmbientRgb(ambientColor),
    theme,
  };

  // Track when playback stops so we smoothly decay for up to 2s then completely cancel rAF
  useEffect(() => {
    if (isPlaying) {
      notPlayingSinceRef.current = null;
      wakeRef.current();
    } else if (notPlayingSinceRef.current === null) {
      notPlayingSinceRef.current = performance.now();
      wakeRef.current();
    }
  }, [isPlaying]);

  const targetFps = getTargetCanvasFps(runtime.effectivePerformanceMode, runtime.frozen);
  const canRun =
    horizonAudio.enabled &&
    runtime.studioEnabled &&
    !runtime.frozen &&
    runtime.effectivePerformanceMode !== 'ultraLight' &&
    targetFps > 0;

  // Subscribe to decoupled audio frames without causing React re-renders
  useEffect(() => {
    return subscribeAudio((data) => {
      rawBandsRef.current = data.bands;
      if (liveRef.current.isPlaying) {
        wakeRef.current();
      }
    });
  }, [subscribeAudio]);

  // Wake canvas when visual style/theme/opacity changes while playing
  useEffect(() => {
    if (canRun && isPlaying) {
      wakeRef.current();
    }
  }, [canRun, isPlaying, horizonAudio.style, horizonAudio.opacity, ambientColor, theme]);

  // Main throttled rAF renderer with strict zero-idle shutdown
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const clearAndReset = () => {
      smoothedRef.current.fill(0);
      peaksRef.current.fill(0);
      envelopeRef.current = 0;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    };

    if (!canRun) {
      wakeRef.current = () => {};
      clearAndReset();
      return;
    }

    let cssW = Math.max(320, canvas.clientWidth || window.innerWidth || 1280);
    const cssH = CANVAS_HEIGHT;

    const syncSize = () => {
      cssW = Math.max(320, canvas.clientWidth || window.innerWidth || 1280);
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

    let disposed = false;
    let rafId = 0;
    let timerId = 0;
    let running = false;
    let lastDrawMs = 0;
    const frameIntervalMs = 1000 / targetFps;

    // Reusable coordinate arrays for ribbon curves (zero per-frame heap allocations)
    const ribbonX = new Float32Array(RIBBON_HALF_POINTS * 2 + 1);
    const ribbonY1 = new Float32Array(RIBBON_HALF_POINTS * 2 + 1);
    const ribbonY2 = new Float32Array(RIBBON_HALF_POINTS * 2 + 1);

    const stopLoop = () => {
      if (timerId) {
        window.clearTimeout(timerId);
        timerId = 0;
      }
      if (rafId) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
      running = false;
      lastDrawMs = 0;
    };

    const scheduleNext = (delayMs: number) => {
      if (disposed || !running) return;
      if (delayMs > 4) {
        timerId = window.setTimeout(() => {
          timerId = 0;
          if (!disposed && running) {
            rafId = window.requestAnimationFrame(drawFrame);
          }
        }, delayMs);
      } else {
        rafId = window.requestAnimationFrame(drawFrame);
      }
    };

    const drawSmoothRibbonPath = (
      xs: Float32Array,
      ys: Float32Array,
      count: number,
      baselineY: number,
      closeFill: boolean,
    ) => {
      ctx.beginPath();
      if (closeFill) {
        ctx.moveTo(xs[0], baselineY);
        ctx.lineTo(xs[0], ys[0]);
      } else {
        ctx.moveTo(xs[0], ys[0]);
      }

      for (let i = 0; i < count - 1; i += 1) {
        const x0 = xs[i];
        const y0 = ys[i];
        const x1 = xs[i + 1];
        const y1 = ys[i + 1];
        const cx = (x0 + x1) * 0.5;
        ctx.bezierCurveTo(cx, y0, cx, y1, x1, y1);
      }

      if (closeFill) {
        ctx.lineTo(xs[count - 1], baselineY);
        ctx.closePath();
      }
    };

    const drawFrame = (nowMs: number) => {
      rafId = 0;
      if (disposed) {
        stopLoop();
        return;
      }

      if (lastDrawMs !== 0 && nowMs - lastDrawMs < frameIntervalMs * 0.85) {
        scheduleNext(Math.max(0, frameIntervalMs - (nowMs - lastDrawMs)));
        return;
      }

      const dt =
        lastDrawMs === 0 ? 1 / targetFps : clamp((nowMs - lastDrawMs) / 1000, 0.01, 0.12);
      lastDrawMs = nowMs;

      const state = liveRef.current;
      const opacity = clamp(state.horizonAudio.opacity, 0.15, 1.0);
      const isLight = state.theme === 'light';
      const rgb = state.rgb;
      const altRgb = shiftAccentRgb(rgb);
      const hiRgb = brightenRgb(rgb, isLight ? 25 : 85);

      const notPlayingElapsed =
        state.isPlaying || notPlayingSinceRef.current === null
          ? 0
          : nowMs - notPlayingSinceRef.current;
      const idleExpired = !state.isPlaying && notPlayingElapsed > IDLE_STOP_MS;

      const targetEnv = state.isPlaying ? 1 : 0;
      const envRate = state.isPlaying ? 7.5 : idleExpired ? 6.0 : 3.2;
      envelopeRef.current += (targetEnv - envelopeRef.current) * (1 - Math.exp(-envRate * dt));

      const smoothed = smoothedRef.current;
      const peaks = peaksRef.current;
      const src = rawBandsRef.current;
      const attack = 1 - Math.exp(-18 * dt);
      const decay = 1 - Math.exp(-7.5 * dt);
      const peakDecay = 1 - Math.exp(-2.8 * dt);

      let maxEnergy = envelopeRef.current;
      for (let i = 0; i < HALF_BARS; i += 1) {
        const rawVal =
          state.isPlaying && src.length > 0
            ? clamp(Number(src[Math.min(src.length - 1, i)]) || 0, 0, 1)
            : 0;
        const boosted = rawVal > 0 ? Math.min(1, Math.pow(rawVal, 0.72) * 1.12) : 0;
        const target = boosted * envelopeRef.current;

        const cur = smoothed[i];
        smoothed[i] = target > cur ? cur + (target - cur) * attack : cur + (target - cur) * decay;
        if (smoothed[i] < 0.001) smoothed[i] = 0;

        if (smoothed[i] > peaks[i]) {
          peaks[i] = smoothed[i];
        } else {
          peaks[i] = Math.max(0, peaks[i] - peakDecay * 0.45);
        }

        if (smoothed[i] > maxEnergy) maxEnergy = smoothed[i];
        if (peaks[i] > maxEnergy) maxEnergy = peaks[i];
      }

      ctx.setTransform(INTERNAL_DPR, 0, 0, INTERNAL_DPR, 0, 0);
      ctx.clearRect(0, 0, cssW, cssH);

      // Completely halt rAF once idle decay finishes (ZERO IDLE COST)
      if (idleExpired && maxEnergy < 0.004 && envelopeRef.current < 0.004) {
        smoothed.fill(0);
        peaks.fill(0);
        envelopeRef.current = 0;
        stopLoop();
        return;
      }

      const style = state.horizonAudio.style;
      const tSec = nowMs * 0.001;

      if (style === 'ribbon') {
        const baselineY = cssH - 4;
        const totalPts = RIBBON_HALF_POINTS * 2 + 1;
        const spanW = Math.min(cssW * 0.88, 1280);
        const startX = (cssW - spanW) * 0.5;
        const maxWaveH = cssH * 0.68;

        for (let idx = 0; idx < totalPts; idx += 1) {
          const u = idx / (totalPts - 1); // 0..1 left to right
          const distFromCenter = Math.abs(u - 0.5) * 2; // 0 at center, 1 at edges
          const bandIdx = Math.min(
            HALF_BARS - 1,
            Math.floor(distFromCenter * (HALF_BARS - 1)),
          );
          const nextBandIdx = Math.min(HALF_BARS - 1, bandIdx + 1);
          const frac = distFromCenter * (HALF_BARS - 1) - bandIdx;
          const energy = smoothed[bandIdx] * (1 - frac) + smoothed[nextBandIdx] * frac;

          // Smooth Hann taper toward outer edges
          const taper = Math.pow(Math.cos(distFromCenter * Math.PI * 0.5), 1.35);
          const organic1 = 1 + 0.09 * Math.sin(tSec * 2.4 + distFromCenter * 5.2);
          const organic2 = 1 + 0.12 * Math.cos(tSec * 1.85 - distFromCenter * 4.4);

          const h1 = (4 * envelopeRef.current + energy * maxWaveH * 0.94 * organic1) * taper;
          const h2 = (3 * envelopeRef.current + energy * maxWaveH * 0.72 * organic2) * taper;

          ribbonX[idx] = startX + u * spanW;
          ribbonY1[idx] = baselineY - h1;
          ribbonY2[idx] = baselineY - h2;
        }

        // Back liquid aura ribbon
        const backGrad = ctx.createLinearGradient(0, baselineY - maxWaveH, 0, baselineY);
        backGrad.addColorStop(
          0,
          `rgba(${altRgb.r}, ${altRgb.g}, ${altRgb.b}, ${(0.44 * opacity).toFixed(3)})`,
        );
        backGrad.addColorStop(
          0.6,
          `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${(0.22 * opacity).toFixed(3)})`,
        );
        backGrad.addColorStop(1, `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0)`);

        drawSmoothRibbonPath(ribbonX, ribbonY1, totalPts, baselineY, true);
        ctx.fillStyle = backGrad;
        ctx.fill();

        // Front primary liquid wave
        const frontGrad = ctx.createLinearGradient(0, baselineY - maxWaveH * 0.8, 0, baselineY);
        frontGrad.addColorStop(
          0,
          `rgba(${hiRgb.r}, ${hiRgb.g}, ${hiRgb.b}, ${(0.56 * opacity).toFixed(3)})`,
        );
        frontGrad.addColorStop(
          0.55,
          `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${(0.28 * opacity).toFixed(3)})`,
        );
        frontGrad.addColorStop(1, `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0)`);

        drawSmoothRibbonPath(ribbonX, ribbonY2, totalPts, baselineY, true);
        ctx.fillStyle = frontGrad;
        ctx.fill();

        // Crisp luminous liquid crest highlight on primary & back curves
        drawSmoothRibbonPath(ribbonX, ribbonY1, totalPts, baselineY, false);
        ctx.strokeStyle = isLight
          ? `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${(0.55 * opacity * envelopeRef.current).toFixed(3)})`
          : `rgba(${hiRgb.r}, ${hiRgb.g}, ${hiRgb.b}, ${(0.62 * opacity * envelopeRef.current).toFixed(3)})`;
        ctx.lineWidth = 1.4;
        ctx.stroke();

        drawSmoothRibbonPath(ribbonX, ribbonY2, totalPts, baselineY, false);
        ctx.strokeStyle = isLight
          ? `rgba(255, 255, 255, ${(0.82 * opacity * envelopeRef.current).toFixed(3)})`
          : `rgba(255, 255, 255, ${(0.76 * opacity * envelopeRef.current).toFixed(3)})`;
        ctx.lineWidth = 1.6;
        ctx.stroke();
      } else if (style === 'bars') {
        // 32 sleek rounded Liquid Glass vertical bars mirrored symmetrically from center
        const baselineY = cssH * 0.78;
        const maxBarH = baselineY - 12;
        const maxReflH = cssH - baselineY - 4;
        const totalSpan = Math.min(cssW * 0.62, 680);
        const startX = (cssW - totalSpan) * 0.5;
        const gap = Math.max(4, Math.round(totalSpan * 0.011));
        const barW = Math.max(5, (totalSpan - gap * (BAR_COUNT - 1)) / BAR_COUNT);

        const barGrad = ctx.createLinearGradient(0, baselineY - maxBarH, 0, baselineY);
        barGrad.addColorStop(
          0,
          `rgba(${hiRgb.r}, ${hiRgb.g}, ${hiRgb.b}, ${(0.92 * opacity).toFixed(3)})`,
        );
        barGrad.addColorStop(
          0.55,
          `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${(0.68 * opacity).toFixed(3)})`,
        );
        barGrad.addColorStop(
          1,
          `rgba(${altRgb.r}, ${altRgb.g}, ${altRgb.b}, ${(0.28 * opacity).toFixed(3)})`,
        );

        const reflGrad = ctx.createLinearGradient(0, baselineY + 2, 0, cssH);
        reflGrad.addColorStop(
          0,
          `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${(0.28 * opacity).toFixed(3)})`,
        );
        reflGrad.addColorStop(1, `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0)`);

        for (let i = 0; i < BAR_COUNT; i += 1) {
          // Mirror symmetrically from center (indices 15 & 16 are bass center)
          const symIdx = i < HALF_BARS ? HALF_BARS - 1 - i : i - HALF_BARS;
          const taper = 1 - (symIdx / HALF_BARS) * 0.28;
          const val = smoothed[symIdx] * taper;
          const peakVal = peaks[symIdx] * taper;
          const barH = Math.max(3 * envelopeRef.current, val * maxBarH);
          const x = startX + i * (barW + gap);
          const y = baselineY - barH;

          // Liquid glass bar body
          ctx.fillStyle = barGrad;
          drawRoundedRectPath(ctx, x, y, barW, barH, barW * 0.5);
          ctx.fill();

          // Top luminous glass specular edge
          if (barH > 6) {
            ctx.fillStyle = `rgba(255, 255, 255, ${(0.55 * opacity * envelopeRef.current).toFixed(3)})`;
            drawRoundedRectPath(ctx, x + 1, y + 1, Math.max(1, barW - 2), 2.5, 1.25);
            ctx.fill();
          }

          // Floating soft glass peak cap
          if (peakVal > 0.06) {
            const capY = baselineY - peakVal * maxBarH - 4.5;
            ctx.fillStyle = isLight
              ? `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${(0.65 * opacity).toFixed(3)})`
              : `rgba(255, 255, 255, ${(0.78 * opacity).toFixed(3)})`;
            drawRoundedRectPath(ctx, x, Math.max(4, capY), barW, 2.5, 1.25);
            ctx.fill();
          }

          // Soft mirrored reflection below baseline
          const reflH = Math.min(maxReflH, barH * 0.34);
          if (reflH > 1.5) {
            ctx.fillStyle = reflGrad;
            drawRoundedRectPath(ctx, x, baselineY + 2, barW, reflH, barW * 0.4);
            ctx.fill();
          }
        }
      } else {
        // 'halo': Soft radial horizon arc pulsing smoothly with bass & mids
        const bass = (smoothed[0] + smoothed[1] + smoothed[2] + smoothed[3]) * 0.25;
        const mids =
          (smoothed[4] + smoothed[5] + smoothed[6] + smoothed[7] + smoothed[8] + smoothed[9]) / 6;
        const highs = (smoothed[10] + smoothed[11] + smoothed[12] + smoothed[13]) * 0.25;

        const centerX = cssW * 0.5;
        const baseRadius = Math.min(cssW * 0.36, 420);
        const arcCenterY = cssH + baseRadius * 0.72;
        const pulseR = baseRadius + bass * 42 + mids * 18;

        // Soft wide radial horizon bloom
        const bloomGrad = ctx.createRadialGradient(
          centerX,
          cssH + 14,
          12,
          centerX,
          cssH + 14,
          Math.min(cssW * 0.44, 480) * (0.82 + bass * 0.28),
        );
        bloomGrad.addColorStop(
          0,
          `rgba(${hiRgb.r}, ${hiRgb.g}, ${hiRgb.b}, ${((0.32 + bass * 0.26) * opacity * envelopeRef.current).toFixed(3)})`,
        );
        bloomGrad.addColorStop(
          0.45,
          `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${((0.18 + mids * 0.16) * opacity * envelopeRef.current).toFixed(3)})`,
        );
        bloomGrad.addColorStop(1, `rgba(${altRgb.r}, ${altRgb.g}, ${altRgb.b}, 0)`);

        ctx.fillStyle = bloomGrad;
        ctx.fillRect(0, 0, cssW, cssH);

        // Outer translucent halo arc
        const arcSpan = 0.48 + mids * 0.12;
        ctx.save();
        ctx.strokeStyle = `rgba(${altRgb.r}, ${altRgb.g}, ${altRgb.b}, ${((0.32 + mids * 0.35) * opacity * envelopeRef.current).toFixed(3)})`;
        ctx.lineWidth = 5 + bass * 8;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.arc(centerX, arcCenterY, pulseR + 8, -Math.PI * 0.5 - arcSpan, -Math.PI * 0.5 + arcSpan);
        ctx.stroke();

        // Crisp luminous inner liquid filament arc
        const filamentGrad = ctx.createLinearGradient(
          centerX - baseRadius * 0.6,
          0,
          centerX + baseRadius * 0.6,
          0,
        );
        filamentGrad.addColorStop(0, `rgba(${hiRgb.r}, ${hiRgb.g}, ${hiRgb.b}, 0)`);
        filamentGrad.addColorStop(
          0.25,
          `rgba(${hiRgb.r}, ${hiRgb.g}, ${hiRgb.b}, ${((0.68 + highs * 0.25) * opacity * envelopeRef.current).toFixed(3)})`,
        );
        filamentGrad.addColorStop(
          0.5,
          `rgba(255, 255, 255, ${((0.84 + bass * 0.16) * opacity * envelopeRef.current).toFixed(3)})`,
        );
        filamentGrad.addColorStop(
          0.75,
          `rgba(${hiRgb.r}, ${hiRgb.g}, ${hiRgb.b}, ${((0.68 + highs * 0.25) * opacity * envelopeRef.current).toFixed(3)})`,
        );
        filamentGrad.addColorStop(1, `rgba(${hiRgb.r}, ${hiRgb.g}, ${hiRgb.b}, 0)`);

        ctx.strokeStyle = filamentGrad;
        ctx.lineWidth = 2.0 + mids * 2.2;
        ctx.beginPath();
        ctx.arc(centerX, arcCenterY, pulseR, -Math.PI * 0.5 - arcSpan * 0.92, -Math.PI * 0.5 + arcSpan * 0.92);
        ctx.stroke();
        ctx.restore();
      }

      const renderMs = performance.now() - nowMs;
      scheduleNext(Math.max(0, frameIntervalMs - Math.max(0, renderMs) - 2));
    };

    const startLoop = () => {
      if (disposed || running) return;
      const st = liveRef.current;
      const elapsed =
        st.isPlaying || notPlayingSinceRef.current === null
          ? 0
          : performance.now() - notPlayingSinceRef.current;
      if (!st.isPlaying && elapsed > IDLE_STOP_MS && envelopeRef.current < 0.004) {
        return;
      }
      running = true;
      lastDrawMs = 0;
      rafId = window.requestAnimationFrame(drawFrame);
    };

    wakeRef.current = startLoop;
    startLoop();

    return () => {
      disposed = true;
      wakeRef.current = () => {};
      stopLoop();
      ro?.disconnect();
      window.removeEventListener('resize', syncSize);
      clearAndReset();
    };
  }, [canRun, targetFps]);

  return (
    <div
      aria-hidden="true"
      className="fixed inset-x-0 pointer-events-none select-none overflow-hidden"
      style={{
        bottom: dockEnabled ? 68 : 0,
        height: CANVAS_HEIGHT,
        zIndex: 2,
        transition: 'bottom 320ms cubic-bezier(0.22, 1, 0.36, 1)',
      }}
    >
      <canvas ref={canvasRef} className="w-full h-full block" />
    </div>
  );
});
