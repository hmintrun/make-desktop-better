import type { ResolvedTheme, ThemeMode, WallpaperInfo } from './types';

let sharedLuminanceCanvas: HTMLCanvasElement | null = null;
let sharedLuminanceCtx: CanvasRenderingContext2D | null = null;

function getSharedLuminanceCanvas(size: number): {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
} | null {
  if (typeof document === 'undefined') return null;
  if (!sharedLuminanceCanvas) {
    sharedLuminanceCanvas = document.createElement('canvas');
    sharedLuminanceCanvas.width = size;
    sharedLuminanceCanvas.height = size;
    sharedLuminanceCtx = sharedLuminanceCanvas.getContext('2d', { willReadFrequently: true });
  }
  if (!sharedLuminanceCtx) return null;
  if (sharedLuminanceCanvas.width !== size) sharedLuminanceCanvas.width = size;
  if (sharedLuminanceCanvas.height !== size) sharedLuminanceCanvas.height = size;
  return { canvas: sharedLuminanceCanvas, ctx: sharedLuminanceCtx };
}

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
export function resolveAutoTheme(
  luminance: number,
  mode: ThemeMode,
  threshold: number = 0.52,
): ResolvedTheme {
  if (mode === 'light') {
    return 'light';
  }
  if (mode === 'dark') {
    return 'dark';
  }
  return luminance >= threshold ? 'light' : 'dark';
}

/**
 * Maps a screen-space rectangle into source wallpaper image coordinates respecting `style`.
 */
export function mapScreenRectToWallpaperImage(
  screenRect: { x: number; y: number; width: number; height: number },
  monitorSize: { width: number; height: number },
  imgWidth: number,
  imgHeight: number,
  style: WallpaperInfo['style'] = 'fill',
): { x: number; y: number; width: number; height: number } {
  const mw = Math.max(1, monitorSize.width);
  const mh = Math.max(1, monitorSize.height);
  const iw = Math.max(1, imgWidth);
  const ih = Math.max(1, imgHeight);

  if (style === 'stretch') {
    return {
      x: Math.max(0, (screenRect.x / mw) * iw),
      y: Math.max(0, (screenRect.y / mh) * ih),
      width: Math.max(1, (screenRect.width / mw) * iw),
      height: Math.max(1, (screenRect.height / mh) * ih),
    };
  }

  if (style === 'fit') {
    const scale = Math.min(mw / iw, mh / ih);
    const renderedW = iw * scale;
    const renderedH = ih * scale;
    const offsetX = (mw - renderedW) / 2;
    const offsetY = (mh - renderedH) / 2;
    const x = Math.max(0, Math.min(iw - 1, (screenRect.x - offsetX) / scale));
    const y = Math.max(0, Math.min(ih - 1, (screenRect.y - offsetY) / scale));
    return {
      x,
      y,
      width: Math.max(1, Math.min(iw - x, screenRect.width / scale)),
      height: Math.max(1, Math.min(ih - y, screenRect.height / scale)),
    };
  }

  if (style === 'center') {
    const offsetX = (mw - iw) / 2;
    const offsetY = (mh - ih) / 2;
    const x = Math.max(0, Math.min(iw - 1, screenRect.x - offsetX));
    const y = Math.max(0, Math.min(ih - 1, screenRect.y - offsetY));
    return {
      x,
      y,
      width: Math.max(1, Math.min(iw - x, screenRect.width)),
      height: Math.max(1, Math.min(ih - y, screenRect.height)),
    };
  }

  if (style === 'tile') {
    const x = ((screenRect.x % iw) + iw) % iw;
    const y = ((screenRect.y % ih) + ih) % ih;
    return {
      x,
      y,
      width: Math.max(1, Math.min(iw - x, screenRect.width)),
      height: Math.max(1, Math.min(ih - y, screenRect.height)),
    };
  }

  // 'fill' (cover)
  const scale = Math.max(mw / iw, mh / ih);
  const renderedW = iw * scale;
  const renderedH = ih * scale;
  const offsetX = (renderedW - mw) / 2;
  const offsetY = (renderedH - mh) / 2;

  return {
    x: Math.max(0, (screenRect.x + offsetX) / scale),
    y: Math.max(0, (screenRect.y + offsetY) / scale),
    width: Math.max(1, screenRect.width / scale),
    height: Math.max(1, screenRect.height / scale),
  };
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
    const shared = getSharedLuminanceCanvas(sampleSize);
    if (!shared) {
      return 0.5;
    }
    const { ctx } = shared;

    ctx.clearRect(0, 0, sampleSize, sampleSize);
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
