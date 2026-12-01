import { app } from 'electron';
import { ChildProcessWithoutNullStreams, spawn } from 'child_process';
import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as path from 'path';
import type {
  AudioSpectrumState,
  DockAppsSnapshot,
  MediaState,
  ProcessInfo,
  SystemControlAction,
  SystemStatusState,
  TaskbarStyle,
  TelemetryState,
} from './store';

export interface BridgeReadyEvent {
  version: string;
}

export interface BridgeErrorEvent {
  scope: string;
  message: string;
}

export interface WorkspaceVisibilityEvent {
  islandObstructed: boolean;
  dockObstructed: boolean;
  desktopOccluded: boolean;
  fullscreenActive: boolean;
}

export interface TaskbarStateEvent {
  applied: boolean;
  autoHide: boolean;
  style: TaskbarStyle;
  centerAlign: boolean;
  compactSearch: boolean;
}

export interface BridgeRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface WorkspaceZonesPayload {
  desktopHwnd: string;
  islandHwnd: string;
  dockHwnd: string;
  displayBounds: BridgeRect;
  islandZone: BridgeRect;
  dockZone: BridgeRect;
}

type BridgeIncomingMessage =
  | { type: 'media'; data: MediaState }
  | { type: 'telemetry'; data: TelemetryState }
  | { type: 'audio'; data: AudioSpectrumState }
  | { type: 'processes'; data: ProcessInfo[] }
  | { type: 'islandObstruction'; data: { obstructed: boolean } }
  | { type: 'workspaceVisibility'; data: WorkspaceVisibilityEvent }
  | { type: 'dockApps'; data: DockAppsSnapshot }
  | { type: 'systemStatus'; data: SystemStatusState }
  | { type: 'taskbarState'; data: TaskbarStateEvent }
  | { type: 'ready'; data: BridgeReadyEvent }
  | { type: 'error'; data: BridgeErrorEvent };

const MAX_RESTARTS = 5;
const BACKOFF_DELAYS_MS = [1000, 2000, 4000, 8000, 15000];
const STABLE_UPTIME_MS = 30000;

function roundRect(rect: BridgeRect): BridgeRect {
  return {
    left: Math.round(rect.left),
    top: Math.round(rect.top),
    right: Math.round(rect.right),
    bottom: Math.round(rect.bottom),
  };
}

export class BridgeClient extends EventEmitter {
  private child: ChildProcessWithoutNullStreams | null = null;
  private stdoutBuffer = '';
  private restartAttempts = 0;
  private restartTimer: NodeJS.Timeout | null = null;
  private isShuttingDown = false;
  private startedAt = 0;

  private resolveBridgeExecutable(): string | null {
    const candidates = [
      path.join(
        app.isPackaged ? process.resourcesPath : app.getAppPath(),
        'native',
        'bin',
        'LiquidBridge.exe'
      ),
      path.join(__dirname, '..', 'native', 'bin', 'LiquidBridge.exe'),
      path.join(process.cwd(), 'native', 'bin', 'LiquidBridge.exe'),
    ];

    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
    return null;
  }

  private emitError(err: BridgeErrorEvent): void {
    if (this.listenerCount('error') > 0) {
      this.emit('error', err);
    }
  }

  start(): void {
    if (this.isShuttingDown || this.child) {
      return;
    }

    const exePath = this.resolveBridgeExecutable();
    if (!exePath) {
      this.emitError({
        scope: 'bridge-client',
        message: 'LiquidBridge.exe not found in native/bin/',
      });
      return;
    }

    this.stdoutBuffer = '';
    this.startedAt = Date.now();

    const child = spawn(exePath, [`--parent-pid=${process.pid}`], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.child = child;

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      this.handleStdoutChunk(chunk);
    });

    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      const msg = chunk.trim();
      if (msg) {
        this.emitError({
          scope: 'bridge-stderr',
          message: msg,
        });
      }
    });

    child.on('error', (err) => {
      this.emitError({
        scope: 'bridge-spawn',
        message: err.message,
      });
    });

    child.on('exit', (code, signal) => {
      const uptime = Date.now() - this.startedAt;
      if (this.child === child) {
        this.child = null;
      }
      this.emit('exit', { code, signal });

      if (this.isShuttingDown) {
        return;
      }

      if (uptime >= STABLE_UPTIME_MS) {
        this.restartAttempts = 0;
      }

      if (this.restartAttempts < MAX_RESTARTS) {
        const delay = BACKOFF_DELAYS_MS[Math.min(this.restartAttempts, BACKOFF_DELAYS_MS.length - 1)];
        this.restartAttempts += 1;
        if (this.restartTimer) {
          clearTimeout(this.restartTimer);
        }
        this.restartTimer = setTimeout(() => {
          this.restartTimer = null;
          this.start();
        }, delay);
      } else {
        this.emitError({
          scope: 'bridge-client',
          message: `LiquidBridge.exe exited repeatedly (code=${code}); auto-restart limit reached.`,
        });
      }
    });
  }

  private handleStdoutChunk(chunk: string): void {
    this.stdoutBuffer += chunk;
    let newlineIndex = this.stdoutBuffer.indexOf('\n');
    while (newlineIndex !== -1) {
      const rawLine = this.stdoutBuffer.slice(0, newlineIndex).replace(/\r$/, '').trim();
      this.stdoutBuffer = this.stdoutBuffer.slice(newlineIndex + 1);
      if (rawLine.length > 0) {
        this.parseLine(rawLine);
      }
      newlineIndex = this.stdoutBuffer.indexOf('\n');
    }
  }

  private parseLine(line: string): void {
    try {
      const parsed = JSON.parse(line) as BridgeIncomingMessage;
      if (!parsed || typeof parsed.type !== 'string') return;
      switch (parsed.type) {
        case 'ready':
          this.emit('ready', parsed.data);
          break;
        case 'media':
          this.emit('media', parsed.data);
          break;
        case 'telemetry':
          this.emit('telemetry', parsed.data);
          break;
        case 'audio':
          this.emit('audio', parsed.data);
          break;
        case 'processes':
          this.emit('processes', parsed.data);
          break;
        case 'islandObstruction':
          this.emit('islandObstruction', parsed.data);
          break;
        case 'workspaceVisibility':
          this.emit('workspaceVisibility', parsed.data);
          break;
        case 'dockApps':
          this.emit('dockApps', parsed.data);
          break;
        case 'systemStatus':
          this.emit('systemStatus', parsed.data);
          break;
        case 'taskbarState':
          this.emit('taskbarState', parsed.data);
          break;
        case 'error':
          this.emitError(parsed.data);
          break;
      }
    } catch {
      // Ignore malformed/partial diagnostic lines cleanly
    }
  }

  private sendCommand(payload: Record<string, unknown>): void {
    if (!this.child || this.child.killed || !this.child.stdin.writable) {
      return;
    }
    try {
      this.child.stdin.write(`${JSON.stringify(payload)}\n`, 'utf8');
    } catch {
      // Ignore broken pipe during exit
    }
  }

  sendMediaAction(
    action: 'playPause' | 'next' | 'prev' | 'seek',
    positionSec = 0
  ): void {
    this.sendCommand({
      cmd: 'media',
      action,
      positionSec: Number.isFinite(positionSec) ? positionSec : 0,
    });
  }

  sendVolume(level?: number, mute?: boolean): void {
    const payload: Record<string, unknown> = { cmd: 'volume' };
    if (typeof level === 'number' && Number.isFinite(level)) {
      payload.level = Math.max(0, Math.min(1, level));
    }
    if (typeof mute === 'boolean') {
      payload.mute = mute;
    }
    this.sendCommand(payload);
  }

  requestProcesses(): void {
    this.sendCommand({ cmd: 'processes' });
  }

  setAudioStream(enabled: boolean): void {
    this.sendCommand({ cmd: 'audioStream', enabled });
  }

  pinDesktop(hwnd: string): void {
    if (!hwnd) return;
    this.sendCommand({ cmd: 'pinDesktop', hwnd });
  }

  keepBottom(hwnd: string): void {
    if (!hwnd) return;
    this.sendCommand({ cmd: 'keepBottom', hwnd });
  }

  stripChrome(hwnd: string, topMost: boolean): void {
    if (!hwnd) return;
    this.sendCommand({ cmd: 'stripChrome', hwnd, topMost });
  }

  setWindowBounds(
    hwnd: string,
    x: number,
    y: number,
    w: number,
    h: number,
    topMost: boolean
  ): void {
    if (!hwnd) return;
    this.sendCommand({
      cmd: 'setBounds',
      hwnd,
      x: Math.round(x),
      y: Math.round(y),
      w: Math.round(w),
      h: Math.round(h),
      topMost,
    });
  }

  setIslandZone(
    hwnd: string,
    left: number,
    top: number,
    right: number,
    bottom: number
  ): void {
    if (!hwnd) return;
    this.sendCommand({
      cmd: 'setIslandZone',
      hwnd,
      left: Math.round(left),
      top: Math.round(top),
      right: Math.round(right),
      bottom: Math.round(bottom),
    });
  }

  setWorkspaceZones(zones: WorkspaceZonesPayload): void {
    this.sendCommand({
      cmd: 'setWorkspaceZones',
      desktopHwnd: zones.desktopHwnd || '',
      islandHwnd: zones.islandHwnd || '',
      dockHwnd: zones.dockHwnd || '',
      displayBounds: roundRect(zones.displayBounds),
      islandZone: roundRect(zones.islandZone),
      dockZone: roundRect(zones.dockZone),
    });
  }

  configureTaskbar(
    autoHide: boolean,
    style: TaskbarStyle,
    centerAlign: boolean,
    compactSearch: boolean
  ): void {
    this.sendCommand({
      cmd: 'configureTaskbar',
      autoHide: Boolean(autoHide),
      style,
      centerAlign: Boolean(centerAlign),
      compactSearch: Boolean(compactSearch),
    });
  }

  restoreTaskbar(): void {
    this.sendCommand({ cmd: 'restoreTaskbar' });
  }

  setTelemetryInterval(intervalMs: number, paused: boolean): void {
    const clamped = Math.round(Math.max(600, Math.min(15000, intervalMs)));
    this.sendCommand({
      cmd: 'setTelemetryInterval',
      intervalMs: clamped,
      paused: Boolean(paused),
    });
  }

  setDockTracking(enabled: boolean): void {
    this.sendCommand({ cmd: 'setDockTracking', enabled: Boolean(enabled) });
  }

  requestDockApps(): void {
    this.sendCommand({ cmd: 'requestDockApps' });
  }

  dockActivate(hwnd?: string, exePath?: string, args?: string, acknowledgeAttention?: number[]): void {
    this.sendCommand({
      cmd: 'dockActivate',
      hwnd: hwnd ?? '',
      exePath: exePath ?? '',
      args: args ?? '',
      acknowledgeAttention,
    });
  }

  dockFocus(hwnd?: string, acknowledgeAttention?: number[]): void {
    if (!hwnd) return;
    this.sendCommand({
      cmd: 'dockFocus',
      hwnd: String(hwnd),
      acknowledgeAttention,
    });
  }

  dockLaunch(exePath: string, args?: string): void {
    this.sendCommand({
      cmd: 'dockLaunch',
      exePath,
      args: args ?? '',
    });
  }

  dockClose(hwnd: string): void {
    if (!hwnd) return;
    this.sendCommand({
      cmd: 'dockClose',
      hwnd,
    });
  }

  dockOpenStart(): void {
    this.sendCommand({ cmd: 'dockOpenStart' });
  }

  systemControl(action: SystemControlAction, value?: number): void {
    const payload: Record<string, unknown> = {
      cmd: 'systemControl',
      action,
    };
    if (typeof value === 'number' && Number.isFinite(value)) {
      payload.value = Math.round(value);
    }
    this.sendCommand(payload);
  }

  requestSystemStatus(): void {
    this.sendCommand({ cmd: 'requestSystemStatus' });
  }

  shutdown(): void {
    this.isShuttingDown = true;
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }

    const child = this.child;
    if (!child) return;

    this.sendCommand({ cmd: 'shutdown' });
    try {
      child.stdin.end();
    } catch {
      // ignore
    }

    setTimeout(() => {
      try {
        if (!child.killed) {
          child.kill();
        }
      } catch {
        // ignore
      }
    }, 450).unref();
  }
}
