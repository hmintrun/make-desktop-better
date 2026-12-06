import React, { useEffect, useRef } from 'react';
import type { ResolvedTheme, WallpaperInfo } from '../../lib/types';
import { usePreblurredWallpaper } from '../../lib/wallpaper-cache';

export interface LiquidGlassSurfaceProps
  extends Omit<React.HTMLAttributes<HTMLDivElement>, 'children'> {
  children?: React.ReactNode;
  theme?: ResolvedTheme;
  wallpaperUrl?: string | null;
  blurredUrlBase?: string | null;
  wallpaperStyle?: WallpaperInfo['style'];
  position?: { x: number; y: number };
  monitorSize?: { width: number; height: number };
  cacheMonitorSize?: { width: number; height: number };
  blur?: number;
  refraction?: number;
  opacity?: number;
  ambientColor?: string | null;
  variant?: 'card' | 'pill';
  interactive?: boolean;
  locked?: boolean;
}

const DEFAULT_POSITION = { x: 0, y: 0 };
const DEFAULT_MONITOR_SIZE = { width: 1920, height: 1080 };

/**
 * Apple iOS 26 / macOS Tahoe Liquid Glass optical surface.
 * Shares a single pre-blurred wallpaper texture aligned at (-position.x, -position.y),
 * layered with adaptive Light/Dark glass gradient veil, optional ambient color bleed,
 * Fresnel bevel rims, and GPU-translated cursor-tracking specular sheen.
 */
export const LiquidGlassSurface = React.memo(function LiquidGlassSurface({
  children,
  theme = 'light',
  wallpaperUrl = null,
  blurredUrlBase = null,
  wallpaperStyle = 'fill',
  position = DEFAULT_POSITION,
  monitorSize = DEFAULT_MONITOR_SIZE,
  cacheMonitorSize,
  blur = 20,
  refraction = 12,
  opacity = 0.42,
  ambientColor = null,
  variant = 'card',
  interactive = true,
  locked = false,
  className = '',
  style,
  ...rest
}: LiquidGlassSurfaceProps) {
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const sheenRef = useRef<HTMLDivElement | null>(null);

  // Cache rect on pointerenter and translate the leaf sheen sprite via rAF (zero layout reads per move)
  useEffect(() => {
    if (!interactive) return;
    const surface = surfaceRef.current;
    if (!surface) return;
    const hostEl = children !== undefined ? surface : surface.parentElement ?? surface;

    let cachedRect: { left: number; top: number; scaleX: number; scaleY: number } | null = null;
    let pendingX = 0;
    let pendingY = 0;
    let rafId = 0;

    const readRect = () => {
      const r = hostEl.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) {
        cachedRect = null;
        return;
      }
      const scaleX = hostEl.offsetWidth > 0 ? r.width / hostEl.offsetWidth : 1;
      const scaleY = hostEl.offsetHeight > 0 ? r.height / hostEl.offsetHeight : 1;
      cachedRect = { left: r.left, top: r.top, scaleX, scaleY };
    };

    const flushSheen = () => {
      rafId = 0;
      const sheen = sheenRef.current;
      if (!sheen) return;
      if (!cachedRect) readRect();
      if (!cachedRect) return;
      const x = (pendingX - cachedRect.left) / (cachedRect.scaleX || 1);
      const y = (pendingY - cachedRect.top) / (cachedRect.scaleY || 1);
      sheen.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`;
    };

    const onEnter = (event: PointerEvent) => {
      readRect();
      pendingX = event.clientX;
      pendingY = event.clientY;
      if (sheenRef.current) {
        sheenRef.current.style.opacity = '1';
      }
      if (!rafId) {
        rafId = window.requestAnimationFrame(flushSheen);
      }
    };

    const onMove = (event: PointerEvent) => {
      pendingX = event.clientX;
      pendingY = event.clientY;
      if (!rafId) {
        rafId = window.requestAnimationFrame(flushSheen);
      }
    };

    const onLeave = () => {
      cachedRect = null;
      if (rafId) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
      if (sheenRef.current) {
        sheenRef.current.style.opacity = '0';
      }
    };

    const ro =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            cachedRect = null;
          })
        : null;
    ro?.observe(hostEl);

    hostEl.addEventListener('pointerenter', onEnter, { passive: true });
    hostEl.addEventListener('pointermove', onMove, { passive: true });
    hostEl.addEventListener('pointerleave', onLeave, { passive: true });

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      ro?.disconnect();
      hostEl.removeEventListener('pointerenter', onEnter);
      hostEl.removeEventListener('pointermove', onMove);
      hostEl.removeEventListener('pointerleave', onLeave);
    };
  }, [interactive, children]);

  const clampedBlur = Math.max(0, Math.min(48, blur));
  const clampedOpacity = Math.max(0.1, Math.min(0.85, opacity));
  const filterId = variant === 'pill' ? 'liquid-refract-pill' : 'liquid-refract-card';
  const isLight = theme === 'light';
  const cacheTargetSize = cacheMonitorSize ?? monitorSize;

  const preblurredUrl = usePreblurredWallpaper(
    wallpaperUrl,
    clampedBlur,
    cacheTargetSize.width,
    cacheTargetSize.height,
    wallpaperStyle,
    blurredUrlBase,
  );

  const veilGradient = isLight
    ? `linear-gradient(145deg, rgba(255, 255, 255, ${Math.min(0.84, clampedOpacity + 0.18).toFixed(3)}) 0%, rgba(248, 250, 252, ${Math.min(0.76, clampedOpacity + 0.04).toFixed(3)}) 55%, rgba(241, 245, 249, ${Math.min(0.74, clampedOpacity + 0.02).toFixed(3)}) 100%)`
    : `linear-gradient(145deg, rgba(22, 28, 45, ${Math.min(0.88, 0.42 + clampedOpacity * 0.56).toFixed(3)}) 0%, rgba(12, 16, 28, ${Math.min(0.92, 0.52 + clampedOpacity * 0.52).toFixed(3)}) 60%, rgba(8, 11, 20, ${Math.min(0.94, 0.58 + clampedOpacity * 0.48).toFixed(3)}) 100%)`;

  const safeBgUrl = preblurredUrl ? preblurredUrl.replace(/"/g, '%22') : null;

  return (
    <div
      ref={surfaceRef}
      data-theme={theme}
      data-locked={locked ? 'true' : 'false'}
      className={`liquid-glass-surface ${
        variant === 'pill' ? 'liquid-glass-pill' : 'liquid-glass-card'
      } ${isLight ? 'liquid-theme-light' : 'liquid-theme-dark'} ${className}`}
      style={style}
      {...rest}
    >
      {/* Static optical glass backdrop (Layers 0, 1, 2, 4) promoted cleanly away from Layer 5 repaints */}
      <div
        aria-hidden="true"
        style={{
          position: 'absolute',
          inset: 0,
          borderRadius: 'inherit',
          pointerEvents: 'none',
          zIndex: 0,
          contain: 'strict',
          transform: 'translateZ(0)',
        }}
      >
        {/* Layer 0: Shared pre-blurred wallpaper texture aligned to widget screen coordinates */}
        {safeBgUrl && (
          <div
            style={{
              position: 'absolute',
              inset: 0,
              borderRadius: 'inherit',
              pointerEvents: 'none',
              zIndex: 0,
              contain: 'strict',
              transform: 'translateZ(0)',
              backgroundImage: `url("${safeBgUrl}")`,
              backgroundPosition: `${-position.x}px ${-position.y}px`,
              backgroundSize: `${monitorSize.width}px ${monitorSize.height}px`,
              backgroundRepeat: wallpaperStyle === 'tile' ? 'repeat' : 'no-repeat',
              filter: refraction > 0 ? `url(#${filterId})` : undefined,
            }}
          />
        )}

        {/* Layer 1: Adaptive Light/Dark translucent glass veil */}
        <div
          style={{
            position: 'absolute',
            inset: 0,
            borderRadius: 'inherit',
            pointerEvents: 'none',
            zIndex: 1,
            background: veilGradient,
          }}
        />

        {/* Layer 2: Optional ambient album/status color bleed */}
        {ambientColor && (
          <div
            style={{
              position: 'absolute',
              inset: 0,
              borderRadius: 'inherit',
              pointerEvents: 'none',
              zIndex: 2,
              background: ambientColor,
              opacity: isLight ? 0.16 : 0.24,
              WebkitMaskImage:
                'radial-gradient(115% 95% at 16% 18%, rgba(0, 0, 0, 1) 0%, rgba(0, 0, 0, 0.35) 45%, transparent 78%)',
              maskImage:
                'radial-gradient(115% 95% at 16% 18%, rgba(0, 0, 0, 1) 0%, rgba(0, 0, 0, 0.35) 45%, transparent 78%)',
            }}
          />
        )}

        {/* Layer 4: Fresnel inner bevel rim & specular highlight */}
        <div className="liquid-glass-rim" style={{ zIndex: 4 }} />
      </div>

      {/* Layer 3: GPU-translated cursor-tracking specular sheen */}
      {interactive && (
        <div ref={sheenRef} aria-hidden="true" className="liquid-glass-sheen" style={{ zIndex: 3 }} />
      )}

      {/* Layer 5: GPU-promoted isolated foreground content */}
      {children !== undefined && (
        <div
          style={{
            position: 'relative',
            zIndex: 5,
            width: '100%',
            height: '100%',
            contain: 'layout paint style',
            transform: 'translateZ(0)',
            color: 'var(--lg-ink-primary)',
          }}
        >
          {children}
        </div>
      )}
    </div>
  );
});
