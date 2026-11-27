import { app, Menu, nativeImage, Tray } from 'electron';
import * as zlib from 'zlib';
import type {
  AppConfig,
  BuiltinSceneId,
  DisplayInfo,
  IslandMode,
  LayoutPreset,
  PerformanceMode,
  ThemeMode,
} from './store';

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodeRgbaPng(width: number, height: number, rgba: Uint8Array): Buffer {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc(height * (1 + stride));
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (1 + stride);
    raw[rowStart] = 0; // filter type None
    raw.set(rgba.subarray(y * stride, (y + 1) * stride), rowStart + 1);
  }

  const compressed = zlib.deflateSync(raw);
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function createLiquidOrbIcon(): Electron.NativeImage {
  const size = 32;
  const rgba = new Uint8Array(size * size * 4);
  const cx = 15.5;
  const cy = 15.5;
  const radius = 13.0;

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const dx = x - cx;
      const dy = y - cy;
      const dist = Math.sqrt(dx * dx + dy * dy);
      const coverage = Math.max(0, Math.min(1, radius + 0.75 - dist));
      if (coverage <= 0) continue;

      const nx = dx / radius;
      const ny = dy / radius;
      const radial = Math.min(1, dist / radius);

      // Translucent glass cyan-sky to deep sapphire gradient
      const t = Math.max(0, Math.min(1, (nx + ny + 2) * 0.25));
      let r = 82 + (46 - 82) * t;
      let g = 208 + (134 - 208) * t;
      let b = 255 + (245 - 255) * t;

      // Specular crescent highlight near top-left
      const hx = nx + 0.38;
      const hy = ny + 0.42;
      const hDist = Math.sqrt(hx * hx + hy * hy);
      const specular = Math.max(0, 1 - hDist / 0.58);
      const specBoost = Math.pow(specular, 2.1) * 0.85;

      // Fresnel glass rim glow
      const rim = Math.max(0, (radial - 0.72) / 0.28);
      const rimBoost = Math.pow(rim, 1.4) * (ny < 0.2 ? 0.55 : 0.25);

      const light = Math.min(1, specBoost + rimBoost);
      r = Math.min(255, r + (255 - r) * light);
      g = Math.min(255, g + (255 - g) * light);
      b = Math.min(255, b + (255 - b) * light);

      const alpha = Math.round(coverage * (0.76 + 0.22 * (1 - radial * 0.4) + light * 0.2) * 255);
      const idx = (y * size + x) * 4;
      rgba[idx] = Math.round(r);
      rgba[idx + 1] = Math.round(g);
      rgba[idx + 2] = Math.round(b);
      rgba[idx + 3] = Math.min(255, Math.max(0, alpha));
    }
  }

  const png = encodeRgbaPng(size, size, rgba);
  return nativeImage.createFromBuffer(png);
}

export interface TrayCallbacks {
  onOpenControlCenter: () => void;
  onToggleStudio: () => void;
  onApplyScene: (scene: BuiltinSceneId) => void;
  onSetPerformanceMode: (mode: PerformanceMode) => void;
  onToggleDock: () => void;
  onPeekTaskbar?: () => void;
  onRestoreTaskbar: () => void;
  onToggleLock: () => void;
  onSetThemeMode: (mode: ThemeMode) => void;
  onSetIslandMode: (mode: IslandMode) => void;
  onSwitchMonitor: (displayId: number) => void;
  onToggleAutostart: () => void;
  onResetLayout: (preset?: LayoutPreset) => void;
}

export class TrayManager {
  private tray: Tray | null = null;
  private readonly callbacks: TrayCallbacks;

  constructor(callbacks: TrayCallbacks) {
    this.callbacks = callbacks;
  }

  init(config: AppConfig, displays: DisplayInfo[], activeDisplay: DisplayInfo): void {
    if (this.tray) return;
    const icon = createLiquidOrbIcon();
    this.tray = new Tray(icon);
    this.tray.setToolTip('Liquid Desktop Studio');
    this.tray.on('click', () => {
      this.callbacks.onOpenControlCenter();
    });
    this.updateMenu(config, displays, activeDisplay);
  }

  updateMenu(config: AppConfig, displays: DisplayInfo[], activeDisplay: DisplayInfo): void {
    if (!this.tray) return;

    const template: Electron.MenuItemConstructorOptions[] = [
      {
        label: 'Mở Control Center',
        click: () => this.callbacks.onOpenControlCenter(),
      },
      {
        label: 'Bật Desktop Studio (Ctrl+Alt+D)',
        type: 'checkbox',
        checked: config.eco.studioEnabled,
        click: () => this.callbacks.onToggleStudio(),
      },
      { type: 'separator' },
      {
        label: 'Không gian (Scene)',
        submenu: [
          {
            label: 'Showcase (Trưng bày)',
            type: 'radio',
            checked: config.activeScene === 'showcase',
            click: () => this.callbacks.onApplyScene('showcase'),
          },
          {
            label: 'Focus (Tập trung)',
            type: 'radio',
            checked: config.activeScene === 'focus',
            click: () => this.callbacks.onApplyScene('focus'),
          },
          {
            label: 'Dev (Lập trình)',
            type: 'radio',
            checked: config.activeScene === 'dev',
            click: () => this.callbacks.onApplyScene('dev'),
          },
          {
            label: 'Zen (Tối giản)',
            type: 'radio',
            checked: config.activeScene === 'zen',
            click: () => this.callbacks.onApplyScene('zen'),
          },
        ],
      },
      {
        label: 'Hiệu năng (Performance)',
        submenu: [
          {
            label: 'Hoành tráng (Epic)',
            type: 'radio',
            checked: config.eco.performanceMode === 'epic',
            click: () => this.callbacks.onSetPerformanceMode('epic'),
          },
          {
            label: 'Cân bằng (Balanced)',
            type: 'radio',
            checked: config.eco.performanceMode === 'balanced',
            click: () => this.callbacks.onSetPerformanceMode('balanced'),
          },
          {
            label: 'Siêu nhẹ (Eco • Ctrl+Alt+E)',
            type: 'radio',
            checked: config.eco.performanceMode === 'ultraLight',
            click: () => this.callbacks.onSetPerformanceMode('ultraLight'),
          },
        ],
      },
      {
        label: 'Bật Liquid Glass Dock',
        type: 'checkbox',
        checked: config.dock.enabled,
        click: () => this.callbacks.onToggleDock(),
      },
      {
        label: 'Hiện tạm Taskbar Windows (8s)',
        click: () => this.callbacks.onPeekTaskbar?.(),
      },
      {
        label: 'Khôi phục Taskbar Windows gốc',
        click: () => this.callbacks.onRestoreTaskbar(),
      },
      { type: 'separator' },
      {
        label: config.layoutLocked ? 'Mở kéo thả' : 'Khóa kéo thả',
        type: 'checkbox',
        checked: config.layoutLocked,
        click: () => this.callbacks.onToggleLock(),
      },
      {
        label: 'Giao diện',
        submenu: [
          {
            label: 'Tự động (Auto)',
            type: 'radio',
            checked: config.themeMode === 'auto',
            click: () => this.callbacks.onSetThemeMode('auto'),
          },
          {
            label: 'Sáng (Light)',
            type: 'radio',
            checked: config.themeMode === 'light',
            click: () => this.callbacks.onSetThemeMode('light'),
          },
          {
            label: 'Tối (Dark)',
            type: 'radio',
            checked: config.themeMode === 'dark',
            click: () => this.callbacks.onSetThemeMode('dark'),
          },
        ],
      },
      {
        label: 'Dynamic Island',
        submenu: [
          {
            label: 'Tự ẩn thông minh (Khuyên dùng)',
            type: 'radio',
            checked: config.islandMode === 'smart',
            click: () => this.callbacks.onSetIslandMode('smart'),
          },
          {
            label: 'Luôn gọn mép trên (Edge Peek)',
            type: 'radio',
            checked: config.islandMode === 'edge',
            click: () => this.callbacks.onSetIslandMode('edge'),
          },
          {
            label: 'Luôn hiện',
            type: 'radio',
            checked: config.islandMode === 'always',
            click: () => this.callbacks.onSetIslandMode('always'),
          },
          {
            label: 'Ẩn hoàn toàn',
            type: 'radio',
            checked: config.islandMode === 'hidden',
            click: () => this.callbacks.onSetIslandMode('hidden'),
          },
        ],
      },
      {
        label: 'Chuyển màn hình',
        submenu: displays.map((d) => ({
          label: `${d.label} (${d.workArea.width}×${d.workArea.height})${d.isPrimary ? ' • Chính' : ''}`,
          type: 'radio' as const,
          checked: d.id === activeDisplay.id,
          click: () => this.callbacks.onSwitchMonitor(d.id),
        })),
      },
      { type: 'separator' },
      {
        label: 'Chạy cùng Windows',
        type: 'checkbox',
        checked: config.autostart,
        click: () => this.callbacks.onToggleAutostart(),
      },
      {
        label: 'Reset bố cục',
        submenu: [
          {
            label: 'Showcase (Mặc định)',
            click: () => this.callbacks.onResetLayout('showcase'),
          },
          {
            label: 'Bento',
            click: () => this.callbacks.onResetLayout('bento'),
          },
          {
            label: 'Góc thoáng (Corners)',
            click: () => this.callbacks.onResetLayout('corners'),
          },
          {
            label: 'Học tập (Study)',
            click: () => this.callbacks.onResetLayout('study'),
          },
        ],
      },
      { type: 'separator' },
      {
        label: 'Thoát',
        click: () => app.quit(),
      },
    ];

    this.tray.setContextMenu(Menu.buildFromTemplate(template));
  }

  destroy(): void {
    if (this.tray) {
      this.tray.destroy();
      this.tray = null;
    }
  }
}
