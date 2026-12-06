export interface DominantColor {
  rgb: string;
  hex: string;
  hsl: { h: number; s: number; l: number };
}

const FALLBACK_COLOR: DominantColor = {
  rgb: 'rgb(99, 102, 241)',
  hex: '#6366f1',
  hsl: { h: 239, s: 84, l: 67 },
};

function rgbToHsl(r: number, g: number, b: number): { h: number; s: number; l: number } {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const delta = max - min;
  const l = (max + min) / 2;

  let h = 0;
  let s = 0;

  if (delta > 0.0001) {
    s = delta / (1 - Math.abs(2 * l - 1));
    if (max === rn) {
      h = ((gn - bn) / delta) % 6;
    } else if (max === gn) {
      h = (bn - rn) / delta + 2;
    } else {
      h = (rn - gn) / delta + 4;
    }
    h *= 60;
    if (h < 0) {
      h += 360;
    }
  }

  return {
    h: Math.round(h),
    s: Math.round(s * 100),
    l: Math.round(l * 100),
  };
}

function toHex(value: number): string {
  return Math.max(0, Math.min(255, Math.round(value)))
    .toString(16)
    .padStart(2, '0');
}

let sharedColorCanvas: HTMLCanvasElement | null = null;
let sharedColorCtx: CanvasRenderingContext2D | null = null;

function getSharedColorCanvas(size: number): CanvasRenderingContext2D | null {
  if (typeof document === 'undefined') return null;
  if (!sharedColorCanvas) {
    sharedColorCanvas = document.createElement('canvas');
    sharedColorCanvas.width = size;
    sharedColorCanvas.height = size;
    sharedColorCtx = sharedColorCanvas.getContext('2d', { willReadFrequently: true });
  }
  if (!sharedColorCtx) return null;
  if (sharedColorCanvas.width !== size) sharedColorCanvas.width = size;
  if (sharedColorCanvas.height !== size) sharedColorCanvas.height = size;
  return sharedColorCtx;
}

/**
 * Extracts a vivid dominant ambient color from an album-art data URL or image source.
 */
export async function extractDominantColor(
  dataUrl: string | null | undefined,
): Promise<DominantColor> {
  if (!dataUrl || typeof document === 'undefined') {
    return FALLBACK_COLOR;
  }

  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';

    img.onload = () => {
      try {
        const size = 24;
        const ctx = getSharedColorCanvas(size);
        if (!ctx) {
          resolve(FALLBACK_COLOR);
          return;
        }

        ctx.clearRect(0, 0, size, size);
        ctx.drawImage(img, 0, 0, size, size);
        const { data } = ctx.getImageData(0, 0, size, size);

        // 12 hue buckets + neutral fallback accumulator
        const buckets = Array.from({ length: 12 }, () => ({
          r: 0,
          g: 0,
          b: 0,
          weight: 0,
        }));
        let allR = 0;
        let allG = 0;
        let allB = 0;
        let allWeight = 0;

        for (let i = 0; i < data.length; i += 4) {
          const alpha = data[i + 3];
          if (alpha < 128) {
            continue;
          }
          const r = data[i];
          const g = data[i + 1];
          const b = data[i + 2];
          const hsl = rgbToHsl(r, g, b);

          allR += r;
          allG += g;
          allB += b;
          allWeight += 1;

          // Prefer saturated, mid-luminance pixels for clean ambient bleed
          if (hsl.l < 10 || hsl.l > 92 || hsl.s < 14) {
            continue;
          }
          const bucketIdx = Math.floor((hsl.h % 360) / 30);
          const weight = 1 + (hsl.s / 100) * 2.5;
          buckets[bucketIdx].r += r * weight;
          buckets[bucketIdx].g += g * weight;
          buckets[bucketIdx].b += b * weight;
          buckets[bucketIdx].weight += weight;
        }

        let best = buckets[0];
        for (const bucket of buckets) {
          if (bucket.weight > best.weight) {
            best = bucket;
          }
        }

        const r = best.weight > 0
          ? Math.round(best.r / best.weight)
          : allWeight > 0
            ? Math.round(allR / allWeight)
            : 99;
        const g = best.weight > 0
          ? Math.round(best.g / best.weight)
          : allWeight > 0
            ? Math.round(allG / allWeight)
            : 102;
        const b = best.weight > 0
          ? Math.round(best.b / best.weight)
          : allWeight > 0
            ? Math.round(allB / allWeight)
            : 241;

        resolve({
          rgb: `rgb(${r}, ${g}, ${b})`,
          hex: `#${toHex(r)}${toHex(g)}${toHex(b)}`,
          hsl: rgbToHsl(r, g, b),
        });
      } catch {
        resolve(FALLBACK_COLOR);
      }
    };

    img.onerror = () => resolve(FALLBACK_COLOR);
    img.src = dataUrl;
  });
}
