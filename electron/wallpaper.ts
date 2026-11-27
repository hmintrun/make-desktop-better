import { app, protocol } from 'electron';
import { execFile } from 'child_process';
import * as crypto from 'crypto';
import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as path from 'path';
import type { WallpaperInfo } from './store';

type WallpaperStyle = WallpaperInfo['style'];

interface CachedWallpaper {
  buffer: Buffer;
  mimeType: string;
  hash: string;
  mtimeMs: number;
  size: number;
  sourcePath: string;
  style: WallpaperStyle;
}

const POLL_INTERVAL_MS = 15000;
const WATCH_DEBOUNCE_MS = 350;

function sniffMimeType(buf: Buffer): string {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return 'image/png';
  }
  if (buf.length >= 2 && buf[0] === 0x42 && buf[1] === 0x4d) {
    return 'image/bmp';
  }
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  return 'image/jpeg';
}

function execRegQuery(valueName: string): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      'reg.exe',
      ['query', 'HKCU\\Control Panel\\Desktop', '/v', valueName],
      { windowsHide: true, timeout: 3000 },
      (err, stdout) => {
        if (err || !stdout) {
          resolve(null);
          return;
        }
        const lines = stdout.split(/\r?\n/);
        for (const line of lines) {
          const match = line.match(new RegExp(`^\\s*${valueName}\\s+REG_\\w+\\s+(.*)$`, 'i'));
          if (match) {
            resolve(match[1].trim());
            return;
          }
        }
        resolve(null);
      }
    );
  });
}

function mapWallpaperStyle(styleRaw: string | null, tileRaw: string | null): WallpaperStyle {
  if (tileRaw === '1') return 'tile';
  switch (styleRaw) {
    case '10':
    case '22':
      return 'fill';
    case '6':
      return 'fit';
    case '2':
      return 'stretch';
    case '0':
      return 'center';
    default:
      return 'fill';
  }
}

export class WallpaperManager extends EventEmitter {
  private readonly transcodedPath: string;
  private cache: CachedWallpaper | null = null;
  private revision = 0;
  private watcher: fs.FSWatcher | null = null;
  private pollTimer: NodeJS.Timeout | null = null;
  private debounceTimer: NodeJS.Timeout | null = null;
  private isRefreshing = false;

  constructor() {
    super();
    const appData = process.env.APPDATA || app.getPath('appData');
    this.transcodedPath = path.join(appData, 'Microsoft', 'Windows', 'Themes', 'TranscodedWallpaper');
  }

  registerProtocol(): void {
    protocol.handle('liquid-asset', async (request) => {
      try {
        const parsed = new URL(request.url);
        if (parsed.hostname === 'wallpaper') {
          if (!this.cache) {
            await this.refresh(false);
          }
          if (this.cache) {
            return new Response(new Uint8Array(this.cache.buffer), {
              status: 200,
              headers: {
                'Content-Type': this.cache.mimeType,
                'Cache-Control': 'no-store',
                'Access-Control-Allow-Origin': '*',
                'X-Content-Type-Options': 'nosniff',
              },
            });
          }
        }
      } catch {
        // fall through to 404
      }
      return new Response('Not Found', { status: 404 });
    });
  }

  async init(): Promise<WallpaperInfo | null> {
    await this.refresh(false);
    this.startWatching();
    return this.getWallpaperInfo();
  }

  getWallpaperInfo(): WallpaperInfo | null {
    if (!this.cache) return null;
    return {
      url: `liquid-asset://wallpaper/current?v=${this.revision}`,
      style: this.cache.style,
      revision: this.revision,
    };
  }

  private async resolveActivePath(): Promise<string | null> {
    try {
      const stat = await fs.promises.stat(this.transcodedPath);
      if (stat.isFile() && stat.size > 0) {
        return this.transcodedPath;
      }
    } catch {
      // Fallback to registry path
    }

    const regPath = await execRegQuery('WallPaper');
    if (regPath && regPath.length > 0) {
      try {
        const stat = await fs.promises.stat(regPath);
        if (stat.isFile() && stat.size > 0) {
          return regPath;
        }
      } catch {
        // ignore missing fallback path
      }
    }
    return null;
  }

  private async readStyle(): Promise<WallpaperStyle> {
    const [styleVal, tileVal] = await Promise.all([
      execRegQuery('WallpaperStyle'),
      execRegQuery('TileWallpaper'),
    ]);
    return mapWallpaperStyle(styleVal, tileVal);
  }

  async refresh(emitIfChanged = true): Promise<boolean> {
    if (this.isRefreshing) return false;
    this.isRefreshing = true;
    try {
      const activePath = await this.resolveActivePath();
      if (!activePath) {
        return false;
      }

      const stat = await fs.promises.stat(activePath);
      if (
        this.cache &&
        this.cache.sourcePath === activePath &&
        this.cache.mtimeMs === stat.mtimeMs &&
        this.cache.size === stat.size
      ) {
        return false;
      }

      const buffer = await fs.promises.readFile(activePath);
      if (buffer.length === 0) return false;

      const hash = crypto.createHash('sha1').update(buffer).digest('hex');
      const style = await this.readStyle();

      const changed =
        !this.cache || this.cache.hash !== hash || this.cache.style !== style;

      this.cache = {
        buffer,
        mimeType: sniffMimeType(buffer),
        hash,
        mtimeMs: stat.mtimeMs,
        size: stat.size,
        sourcePath: activePath,
        style,
      };

      if (changed) {
        this.revision += 1;
        if (emitIfChanged) {
          const info = this.getWallpaperInfo();
          if (info) {
            this.emit('changed', info);
          }
        }
      }
      return changed;
    } catch {
      return false;
    } finally {
      this.isRefreshing = false;
    }
  }

  private scheduleRefresh(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
    }
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      void this.refresh(true);
    }, WATCH_DEBOUNCE_MS);
  }

  private startWatching(): void {
    const themesDir = path.dirname(this.transcodedPath);
    try {
      if (fs.existsSync(themesDir)) {
        this.watcher = fs.watch(themesDir, (_eventType, filename) => {
          if (!filename || filename === 'TranscodedWallpaper') {
            this.scheduleRefresh();
          }
        });
        this.watcher.on('error', () => {
          // Fallback polling continues seamlessly
        });
      }
    } catch {
      // Fallback polling handles directory watch failures
    }

    this.pollTimer = setInterval(() => {
      void this.refresh(true);
    }, POLL_INTERVAL_MS);
    this.pollTimer.unref();
  }

  dispose(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.watcher) {
      try {
        this.watcher.close();
      } catch {
        // ignore
      }
      this.watcher = null;
    }
  }
}
