import { useEffect, useState } from 'react';
import type { WallpaperInfo } from './types';

interface CacheEntry {
  url: string;
  isBlobUrl: boolean;
}

const MAX_CACHE_ENTRIES = 4;
const lruCache = new Map<string, CacheEntry>();
const inFlight = new Map<string, Promise<CacheEntry | null>>();

function makeCacheKey(
  wallpaperUrl: string,
  blurPx: number,
  monitorWidth: number,
  monitorHeight: number,
  style: WallpaperInfo['style'],
  blurredUrlBase?: string | null,
): string {
  const roundedBlur = Math.round(blurPx * 2) / 2;
  const baseTag = blurredUrlBase ? `|u=${blurredUrlBase}` : '';
  return `${wallpaperUrl}${baseTag}|b=${roundedBlur}|w=${Math.round(monitorWidth)}|h=${Math.round(monitorHeight)}|s=${style}`;
}

function getCachedEntry(key: string): CacheEntry | null {
  const hit = lruCache.get(key);
  if (!hit) {
    return null;
  }
  lruCache.delete(key);
  lruCache.set(key, hit);
  return hit;
}

function setCachedEntry(key: string, entry: CacheEntry): void {
  const existing = lruCache.get(key);
  if (existing) {
    lruCache.delete(key);
    if (existing.isBlobUrl && existing.url !== entry.url && typeof URL !== 'undefined') {
      URL.revokeObjectURL(existing.url);
    }
  }
  lruCache.set(key, entry);

  while (lruCache.size > MAX_CACHE_ENTRIES) {
    const oldestKey = lruCache.keys().next().value;
    if (oldestKey === undefined) {
      break;
    }
    const oldest = lruCache.get(oldestKey);
    lruCache.delete(oldestKey);
    if (oldest?.isBlobUrl && typeof URL !== 'undefined') {
      URL.revokeObjectURL(oldest.url);
    }
  }
}

/**
 * Clears all cached pre-blurred wallpaper textures and revokes their ObjectURLs.
 */
export function clearWallpaperCache(): void {
  for (const entry of lruCache.values()) {
    if (entry.isBlobUrl && typeof URL !== 'undefined') {
      URL.revokeObjectURL(entry.url);
    }
  }
  lruCache.clear();
  inFlight.clear();
}

/**
 * Resolves the Rust `liquid-asset` worker pre-blurred wallpaper endpoint URL when running on the
 * Tauri backend (`http://liquid-asset.localhost/wallpaper/current` or explicit `blurredUrlBase`),
 * or returns `null` for Electron / browser preview URLs.
 */
export function buildRustBlurredWallpaperUrl(
  wallpaperUrl: string,
  blurPx: number,
  monitorWidth: number,
  monitorHeight: number,
  style: WallpaperInfo['style'] = 'fill',
  blurredUrlBase?: string | null,
): string | null {
  const roundedBlur = Math.round(Math.max(0, blurPx) * 2) / 2;
  const w = Math.max(1, Math.round(monitorWidth));
  const h = Math.max(1, Math.round(monitorHeight));

  let baseEndpoint: string | null = null;
  let rev: string | null = null;

  if (blurredUrlBase && blurredUrlBase.trim().length > 0) {
    try {
      const parsedBase = new URL(blurredUrlBase);
      baseEndpoint = `${parsedBase.origin}${parsedBase.pathname}`;
      rev = parsedBase.searchParams.get('v');
    } catch {
      baseEndpoint = null;
    }
  }

  if (!baseEndpoint) {
    if (
      wallpaperUrl.startsWith('http://liquid-asset.localhost/wallpaper/current') ||
      wallpaperUrl.startsWith('https://liquid-asset.localhost/wallpaper/current')
    ) {
      try {
        const parsedCurrent = new URL(wallpaperUrl);
        baseEndpoint = `${parsedCurrent.origin}/wallpaper/blurred`;
        rev = parsedCurrent.searchParams.get('v');
      } catch {
        return null;
      }
    } else {
      return null;
    }
  } else if (rev === null) {
    try {
      const parsedCurrent = new URL(wallpaperUrl);
      rev = parsedCurrent.searchParams.get('v');
    } catch {
      // ignore non-standard URL
    }
  }

  const vQuery = rev !== null ? `v=${encodeURIComponent(rev)}&` : '';
  return `${baseEndpoint}?${vQuery}blur=${roundedBlur}&w=${w}&h=${h}&style=${encodeURIComponent(style)}`;
}

function preloadImageEntry(url: string): Promise<CacheEntry | null> {
  if (typeof Image === 'undefined') {
    return Promise.resolve({ url, isBlobUrl: false });
  }
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve({ url, isBlobUrl: false });
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

function drawWallpaperWithStyle(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  canvasW: number,
  canvasH: number,
  scale: number,
  style: WallpaperInfo['style'],
): void {
  const imgW = img.naturalWidth || img.width;
  const imgH = img.naturalHeight || img.height;
  if (!imgW || !imgH) {
    return;
  }

  if (style === 'stretch') {
    ctx.drawImage(img, 0, 0, canvasW, canvasH);
    return;
  }

  if (style === 'fit') {
    const ratio = Math.min(canvasW / imgW, canvasH / imgH);
    const dw = imgW * ratio;
    const dh = imgH * ratio;
    const dx = (canvasW - dw) / 2;
    const dy = (canvasH - dh) / 2;
    ctx.drawImage(img, dx, dy, dw, dh);
    return;
  }

  if (style === 'center') {
    const dw = imgW * scale;
    const dh = imgH * scale;
    const dx = (canvasW - dw) / 2;
    const dy = (canvasH - dh) / 2;
    ctx.drawImage(img, dx, dy, dw, dh);
    return;
  }

  if (style === 'tile') {
    const tileW = Math.max(1, imgW * scale);
    const tileH = Math.max(1, imgH * scale);
    for (let y = 0; y < canvasH; y += tileH) {
      for (let x = 0; x < canvasW; x += tileW) {
        ctx.drawImage(img, x, y, tileW, tileH);
      }
    }
    return;
  }

  // 'fill' (cover)
  const ratio = Math.max(canvasW / imgW, canvasH / imgH);
  const dw = imgW * ratio;
  const dh = imgH * ratio;
  const dx = (canvasW - dw) / 2;
  const dy = (canvasH - dh) / 2;
  ctx.drawImage(img, dx, dy, dw, dh);
}

async function generatePreblurredWallpaper(
  wallpaperUrl: string,
  blurPx: number,
  monitorWidth: number,
  monitorHeight: number,
  style: WallpaperInfo['style'],
  blurredUrlBase?: string | null,
): Promise<CacheEntry | null> {
  const rustBlurredUrl = buildRustBlurredWallpaperUrl(
    wallpaperUrl,
    blurPx,
    monitorWidth,
    monitorHeight,
    style,
    blurredUrlBase,
  );
  if (rustBlurredUrl) {
    const preloaded = await preloadImageEntry(rustBlurredUrl);
    if (preloaded) {
      return preloaded;
    }
    // Fall back to <canvas> pipeline below if Rust pre-blurred image failed to load
  }

  if (
    typeof document === 'undefined' ||
    typeof Image === 'undefined' ||
    typeof URL === 'undefined'
  ) {
    return { url: wallpaperUrl, isBlobUrl: false };
  }

  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';

    img.onload = () => {
      try {
        const safeW = Math.max(1, monitorWidth);
        const safeH = Math.max(1, monitorHeight);
        const scale = Math.min(0.5, 960 / safeW, 540 / safeH);
        const canvasW = Math.max(1, Math.round(safeW * scale));
        const canvasH = Math.max(1, Math.round(safeH * scale));

        const canvas = document.createElement('canvas');
        canvas.width = canvasW;
        canvas.height = canvasH;
        const ctx = canvas.getContext('2d');

        if (!ctx || typeof canvas.toBlob !== 'function' || typeof URL.createObjectURL !== 'function') {
          resolve({ url: wallpaperUrl, isBlobUrl: false });
          return;
        }

        const effectiveBlur = Math.max(0, blurPx * scale);

        if (style === 'fit' || style === 'center') {
          ctx.fillStyle = '#0f172a';
          ctx.fillRect(0, 0, canvasW, canvasH);
        }

        // Base unblurred saturated pass prevents transparent/dark edge bleed from blur kernel
        ctx.filter = 'saturate(1.42) contrast(1.03)';
        drawWallpaperWithStyle(ctx, img, canvasW, canvasH, scale, style);

        if (effectiveBlur > 0.1) {
          ctx.filter = `blur(${effectiveBlur.toFixed(2)}px) saturate(1.42) contrast(1.03)`;
          drawWallpaperWithStyle(ctx, img, canvasW, canvasH, scale, style);
        }
        ctx.filter = 'none';

        canvas.toBlob(
          (blob) => {
            if (!blob) {
              resolve({ url: wallpaperUrl, isBlobUrl: false });
              return;
            }
            const objectUrl = URL.createObjectURL(blob);
            resolve({ url: objectUrl, isBlobUrl: true });
          },
          'image/jpeg',
          0.9,
        );
      } catch {
        resolve({ url: wallpaperUrl, isBlobUrl: false });
      }
    };

    img.onerror = () => resolve({ url: wallpaperUrl, isBlobUrl: false });
    img.src = wallpaperUrl;
  });
}

/**
 * Generates and shares a single 0.5x (max 960x540) pre-blurred wallpaper texture URL across all
 * Liquid Glass cards via an LRU cache (max 4 entries), using the zero-jank Rust `liquid-asset`
 * worker endpoint when available with automatic `<canvas>` fallback for Electron and preview mode.
 */
export function usePreblurredWallpaper(
  wallpaperUrl: string | null | undefined,
  blurPx: number,
  monitorWidth: number,
  monitorHeight: number,
  style: WallpaperInfo['style'] = 'fill',
  blurredUrlBase?: string | null,
): string | null {
  const [debouncedBlur, setDebouncedBlur] = useState<number>(blurPx);

  useEffect(() => {
    if (debouncedBlur === blurPx) {
      return;
    }
    const timer = setTimeout(() => {
      setDebouncedBlur(blurPx);
    }, 120);
    return () => clearTimeout(timer);
  }, [blurPx, debouncedBlur]);

  const activeKey = wallpaperUrl
    ? makeCacheKey(
        wallpaperUrl,
        debouncedBlur,
        monitorWidth,
        monitorHeight,
        style,
        blurredUrlBase,
      )
    : null;

  const [resolved, setResolved] = useState<string | null>(() => {
    if (!activeKey) return null;
    return getCachedEntry(activeKey)?.url ?? null;
  });

  useEffect(() => {
    if (!wallpaperUrl || !activeKey) {
      setResolved(null);
      return;
    }

    const cached = getCachedEntry(activeKey);
    if (cached) {
      setResolved(cached.url);
      return;
    }

    let cancelled = false;
    let promise = inFlight.get(activeKey);

    if (!promise) {
      promise = generatePreblurredWallpaper(
        wallpaperUrl,
        debouncedBlur,
        monitorWidth,
        monitorHeight,
        style,
        blurredUrlBase,
      ).then((entry) => {
        inFlight.delete(activeKey);
        if (entry) {
          setCachedEntry(activeKey, entry);
        }
        return entry;
      });
      inFlight.set(activeKey, promise);
    }

    void promise.then((entry) => {
      if (!cancelled && entry) {
        setResolved(entry.url);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [wallpaperUrl, activeKey, debouncedBlur, monitorWidth, monitorHeight, style, blurredUrlBase]);

  return wallpaperUrl ? resolved : null;
}
