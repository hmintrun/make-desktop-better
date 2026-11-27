import React, { useCallback, useRef } from 'react';
import type { ResolvedTheme, WallpaperInfo } from '../../lib/types';
import { usePreblurredWallpaper } from '../../lib/wallpaper-cache';

export interface LiquidGlassSurfaceProps
  extends Omit<React.HTMLAttributes<HTMLDivElement>, 'children'> {
  children: React.ReactNode;
  theme?: ResolvedTheme;
  wallpaperUrl?: string | null;
  wallpaperStyle?: WallpaperInfo['style'];
  position?: { x: number; y: number };
  monitorSize?: { width: number; height: number };
  blur?: number;
  refraction?: number;
  opacity?: number;
  ambientColor?: string | null;
  variant?: 'card' | 'pill';
  interactive?: boolean;
  locked?: boolean;
}

/**
 * Apple iOS 26 / macOS Tahoe Liquid Glass optical surface.
 * Shares a single pre-blurred wallpaper texture aligned at (-position.x, -position.y),
 * layered with adaptive Light/Dark glass gradient veil, optional ambient color bleed,
 * Fresnel bevel rims, and cursor-tracking specular sheen.
 */
export const LiquidGlassSurface = React.memo(function LiquidGlassSurface({
  children,
  theme = 'light',
  wallpaperUrl = null,
  wallpaperStyle = 'fill',
  position = { x: 0, y: 0 },
  monitorSize = { width: 1920, height: 1080 },
  blur = 20,
  refraction = 12,
  opacity = 0.42,
  ambientColor = null,
  variant = 'card',
  interactive = true,
  locked = false,
  className = '',
  style,
  onPointerMove,
  ...rest
}: LiquidGlassSurfaceProps) {
  const surfaceRef = useRef<HTMLDivElement | null>(null);

  const handlePointerMove = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (interactive && surfaceRef.current) {
        const rect = surfaceRef.current.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          const mx = ((event.clientX - rect.left) / rect.width) * 100;
          const my = ((event.clientY - rect.top) / rect.height) * 100;
          surfaceRef.current.style.setProperty('--mx', `${mx.toFixed(1)}%`);
          surfaceRef.current.style.setProperty('--my', `${my.toFixed(1)}%`);
        }
      }
      onPointerMove?.(event);
    },
    [interactive, onPointerMove],
  );

  const clampedBlur = Math.max(0, Math.min(48, blur));
  const clampedOpacity = Math.max(0.1, Math.min(0.85, opacity));
  const filterId = variant === 'pill' ? 'liquid-refract-pill' : 'liquid-refract-card';
  const isLight = theme === 'light';

  const preblurredUrl = usePreblurredWallpaper(
    wallpaperUrl,
    clampedBlur,
    monitorSize.width,
    monitorSize.height,
    wallpaperStyle,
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
      onPointerMove={handlePointerMove}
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

      {/* Layer 3: Cursor-tracking specular sheen (culled when not hovered) */}
      {interactive && <div aria-hidden="true" className="liquid-glass-sheen" style={{ zIndex: 3 }} />}

      {/* Layer 5: GPU-promoted isolated foreground content */}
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
    </div>
  );
});
