import React, { useMemo } from 'react';

/**
 * Generates a procedural RGBA displacement map data URL modeling curved squircle rim refraction.
 * Center remains neutral (128, 128) for razor-sharp UI readability; outer bevel deflects pixels smoothly.
 */
function generateSquircleRimMap(
  width: number,
  height: number,
  cornerRadius: number,
  rimThickness: number,
): string | null {
  if (typeof document === 'undefined') {
    return null;
  }
  try {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return null;
    }

    const img = ctx.createImageData(width, height);
    const data = img.data;
    const halfW = width / 2;
    const halfH = height / 2;
    const r = Math.min(cornerRadius, halfW, halfH);
    const bx = halfW - r;
    const by = halfH - r;

    for (let y = 0; y < height; y++) {
      const py = y + 0.5 - halfH;
      const ay = Math.abs(py);
      const qy = ay - by;

      for (let x = 0; x < width; x++) {
        const px = x + 0.5 - halfW;
        const ax = Math.abs(px);
        const qx = ax - bx;

        // Signed distance to rounded rectangle interior (<= 0 inside)
        const outX = Math.max(qx, 0);
        const outY = Math.max(qy, 0);
        const outLen = Math.hypot(outX, outY);
        const sdf = outLen + Math.min(Math.max(qx, qy), 0) - r;
        const distInside = -sdf;

        let dispX = 0;
        let dispY = 0;

        if (distInside >= 0 && distInside < rimThickness) {
          const t = 1 - distInside / rimThickness;
          const strength = Math.sin(t * Math.PI * 0.5) * t;

          let nx = 0;
          let ny = 0;
          if (qx > 0 && qy > 0) {
            const len = Math.hypot(qx, qy) || 1;
            nx = (qx / len) * Math.sign(px);
            ny = (qy / len) * Math.sign(py);
          } else if (qx >= qy) {
            nx = Math.sign(px);
          } else {
            ny = Math.sign(py);
          }

          dispX = nx * strength;
          dispY = ny * strength;
        }

        const idx = (y * width + x) * 4;
        data[idx] = Math.round(128 + dispX * 120);
        data[idx + 1] = Math.round(128 + dispY * 120);
        data[idx + 2] = 128;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(img, 0, 0);
    return canvas.toDataURL('image/png');
  } catch {
    return null;
  }
}

export interface LiquidGlassFiltersProps {
  refractionScale?: number;
}

/**
 * Hidden global SVG optical displacement filter definitions for Liquid Glass cards and pills.
 */
export const LiquidGlassFilters = React.memo(function LiquidGlassFilters({
  refractionScale = 12,
}: LiquidGlassFiltersProps) {
  const scale = Math.max(0, Math.min(36, refractionScale));

  const { cardMapUrl, pillMapUrl } = useMemo(() => {
    return {
      cardMapUrl: generateSquircleRimMap(160, 120, 18, 15),
      pillMapUrl: generateSquircleRimMap(160, 48, 24, 12),
    };
  }, []);

  return (
    <svg
      aria-hidden="true"
      width="0"
      height="0"
      style={{
        position: 'fixed',
        width: 0,
        height: 0,
        pointerEvents: 'none',
        overflow: 'hidden',
      }}
    >
      <defs>
        <filter
          id="liquid-refract-card"
          x="-6%"
          y="-6%"
          width="112%"
          height="112%"
          colorInterpolationFilters="sRGB"
        >
          {cardMapUrl && (
            <feImage
              href={cardMapUrl}
              x="0"
              y="0"
              width="100%"
              height="100%"
              preserveAspectRatio="none"
              result="cardDispMap"
            />
          )}
          <feDisplacementMap
            in="SourceGraphic"
            in2={cardMapUrl ? 'cardDispMap' : 'SourceGraphic'}
            scale={cardMapUrl ? scale : 0}
            xChannelSelector="R"
            yChannelSelector="G"
          />
        </filter>

        <filter
          id="liquid-refract-pill"
          x="-6%"
          y="-6%"
          width="112%"
          height="112%"
          colorInterpolationFilters="sRGB"
        >
          {pillMapUrl && (
            <feImage
              href={pillMapUrl}
              x="0"
              y="0"
              width="100%"
              height="100%"
              preserveAspectRatio="none"
              result="pillDispMap"
            />
          )}
          <feDisplacementMap
            in="SourceGraphic"
            in2={pillMapUrl ? 'pillDispMap' : 'SourceGraphic'}
            scale={pillMapUrl ? Math.round(scale * 0.75) : 0}
            xChannelSelector="R"
            yChannelSelector="G"
          />
        </filter>
      </defs>
    </svg>
  );
});
