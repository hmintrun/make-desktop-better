import type { ResolvedTheme, ThemeMode } from './types';

function linearizeChannel(channel255: number): number {
  const clamped = Math.min(255, Math.max(0, channel255));
  const srgb = clamped / 255;
  return srgb <= 0.04045 ? srgb / 12.92 : Math.pow((srgb + 0.055) / 1.055, 2.4);
}

/**
 * Computes WCAG relative luminance in [0, 1] from 8-bit RGB channels.
 */
export function computeLuminance(r: number, g: number, b: number): number {
  const R = linearizeChannel(r);
  const G = linearizeChannel(g);
  const B = linearizeChannel(b);
  return 0.2126 * R + 0.7152 * G + 0.0722 * B;
}

/**
 * Resolves the active glass theme from wallpaper luminance and user theme mode.
 */
export function resolveAutoTheme(luminance: number, mode: ThemeMode): ResolvedTheme {
  if (mode === 'light') {
    return 'light';
  }
  if (mode === 'dark') {
    return 'dark';
  }
  return luminance >= 0.52 ? 'light' : 'dark';
}

/**
 * Samples average relative luminance from a loaded image or canvas, optionally within a sub-rectangle.
 */
export function sampleImageLuminance(
  source: HTMLImageElement | HTMLCanvasElement,
  rect?: { x: number; y: number; width: number; height: number },
): number {
  try {
    const srcW = source instanceof HTMLCanvasElement
      ? source.width
      : source.naturalWidth || source.width;
    const srcH = source instanceof HTMLCanvasElement
      ? source.height
      : source.naturalHeight || source.height;

    if (!srcW || !srcH) {
      return 0.5;
    }

    const sx = rect ? Math.max(0, Math.min(srcW - 1, Math.floor(rect.x))) : 0;
    const sy = rect ? Math.max(0, Math.min(srcH - 1, Math.floor(rect.y))) : 0;
    const sw = rect
      ? Math.max(1, Math.min(srcW - sx, Math.ceil(rect.width)))
      : srcW;
    const sh = rect
      ? Math.max(1, Math.min(srcH - sy, Math.ceil(rect.height)))
      : srcH;

    const sampleSize = 32;
    const canvas = document.createElement('canvas');
    canvas.width = sampleSize;
    canvas.height = sampleSize;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
      return 0.5;
    }

    ctx.drawImage(source, sx, sy, sw, sh, 0, 0, sampleSize, sampleSize);
    const { data } = ctx.getImageData(0, 0, sampleSize, sampleSize);

    let sum = 0;
    let count = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] < 16) {
        continue;
      }
      sum += computeLuminance(data[i], data[i + 1], data[i + 2]);
      count += 1;
    }
    return count > 0 ? sum / count : 0.5;
  } catch {
    return 0.5;
  }
}
