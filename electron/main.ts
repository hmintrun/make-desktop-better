import {
  app,
  BrowserWindow,
  dialog,
  globalShortcut,
  ipcMain,
  protocol,
  screen,
  shell,
} from 'electron';
import type { IpcMainEvent, IpcMainInvokeEvent } from 'electron';
import { spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import type {
  AppConfig,
  AudioSpectrumState,
  BuiltinSceneId,
  DisplayInfo,
  DockActionPayload,
  DockAppsSnapshot,
  DockPinnedItem,
  InitialStatePayload,
  IslandAutoHideState,
  IslandMode,
  LayoutPreset,
  MediaState,
  PerformanceMode,
  PomodoroState,
  ProcessInfo,
  SystemControlAction,
  SystemStatusState,
  TelemetryState,
  ThemeMode,
  ToastNotification,
  WeatherState,
  WidgetId,
  WidgetPosition,
} from './store';
import { BridgeClient, WorkspaceVisibilityEvent } from './bridge-client';
import { EcoManager } from './eco-manager';
import {
  ConfigStore,
  SCENE_PRESETS,
  createEmptyDockAppsSnapshot,
} from './store';
import { TrayManager } from './tray';
import { WallpaperManager } from './wallpaper';
import { makeCityKey, WeatherService } from './weather';
import { isTrustedRendererUrl, selectRendererTarget, type RendererTarget } from './renderer-target';
import { acquireStudioLock } from './runtime-lock';

const ISLAND_WIDTH = 520;
const ISLAND_HEIGHT = 380;
const ISLAND_TOP_OFFSET = 0;
const ISLAND_OBSTRUCTION_ZONE_WIDTH = 320;
const ISLAND_OBSTRUCTION_ZONE_HEIGHT = 52;
const EDGE_TRIGGER_HALF_WIDTH = 95;
const EDGE_TRIGGER_TOP_PX = 3;
const EDGE_TRIGGER_DWELL_MS = 180;
const EDGE_TRIGGER_MAX_DRIFT_X = 48;
const PEEK_CORRIDOR_HALF_WIDTH = 150;
const PEEK_CORRIDOR_HEIGHT = 64;
const PEEK_LEAVE_DELAY_MS = 320;
const EDGE_POLL_INTERVAL_MS = 50;

const DOCK_MAX_WIDTH = 1760;
const DOCK_HEIGHT = 340;
const DOCK_OBSTRUCTION_ZONE_WIDTH = 1120;
const DOCK_OBSTRUCTION_ZONE_HEIGHT = 76;
const DOCK_EDGE_TRIGGER_BOTTOM_PX = 20;
const DOCK_EDGE_DWELL_MS = 120;
const DOCK_EDGE_MAX_DRIFT_X = 96;
const DOCK_PEEK_CORRIDOR_HEIGHT = 118;
const DOCK_PEEK_LEAVE_DELAY_MS = 380;
const DOCK_POLL_INTERVAL_MS = 50;

const WEATHER_REFRESH_INTERVAL_MS = 15 * 60 * 1000;

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: 'liquid-asset',
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: true,
      },
    },
  ]);
  app.commandLine.appendSwitch('js-flags', '--max-old-space-size=192');
}

type WindowKind = 'desktop' | 'island' | 'dock';

let desktopWindow: BrowserWindow | null = null;
let islandWindow: BrowserWindow | null = null;
let dockWindow: BrowserWindow | null = null;
let desktopHwnd = '';
let islandHwnd = '';
let dockHwnd = '';
let isQuitting = false;

let store: ConfigStore;
let bridge: BridgeClient;
let ecoManager: EcoManager;
let wallpaperManager: WallpaperManager;
let weatherService: WeatherService;
let trayManager: TrayManager;
let cachedRendererTarget: RendererTarget | null = null;

let latestMedia: MediaState | null = null;
let latestTelemetry: TelemetryState | null = null;
let latestAudio: AudioSpectrumState | null = null;
let latestWeather: WeatherState | null = null;
let latestWeatherCity: string | null = null;
let weatherRequestVersion = 0;
let latestDockApps: DockAppsSnapshot = createEmptyDockAppsSnapshot();
let latestSystemStatus: SystemStatusState | null = null;

let audioStreamEnabled = false;
let audioDisableTimer: NodeJS.Timeout | null = null;
let weatherTimer: NodeJS.Timeout | null = null;
let repositionTimers: NodeJS.Timeout[] = [];

let islandObstructed = false;
let islandPeeked = false;
let islandExpanded = false;
let edgeHoverSince: number | null = null;
let edgeHoverStartX = 0;
let peekLeaveSince: number | null = null;
let edgePollTimer: NodeJS.Timeout | null = null;

let dockObstructed = false;
let fullscreenActive = false;
let dockPeeked = false;
let dockPopoverOpen = false;
let dockEdgeHoverSince: number | null = null;
let dockEdgeHoverStartX = 0;
let dockPeekLeaveSince: number | null = null;
let dockEdgePollTimer: NodeJS.Timeout | null = null;

let lastDockTrackingEnabled: boolean | null = null;
let lastTelemetryIntervalMs: number | null = null;
let lastTelemetryPaused: boolean | null = null;
let taskbarModifiedInSession = false;
let lastTaskbarSignature = '';
let lastActivePerformanceMode: 'epic' | 'balanced' = 'balanced';
let nextToastId = 1;

function mapDisplay(d: Electron.Display, index: number, primaryId: number): DisplayInfo {
  return {
    id: d.id,
    label: d.label || `Màn hình ${index + 1}`,
    isPrimary: d.id === primaryId,
    bounds: { ...d.bounds },
    workArea: { ...d.workArea },
    scaleFactor: d.scaleFactor,
  };
}

function getAllDisplayInfos(): DisplayInfo[] {
  const primaryId = screen.getPrimaryDisplay().id;
  return screen.getAllDisplays().map((d, idx) => mapDisplay(d, idx, primaryId));
}

function getActiveDisplayInfo(): DisplayInfo {
  const displays = getAllDisplayInfos();
  const preferredId = store.getConfig().activeDisplayId;
  if (preferredId !== null) {
    const matched = displays.find((d) => d.id === preferredId);
    if (matched) return matched;
  }
  return displays.find((d) => d.isPrimary) ?? displays[0];
}

function getWindowHwnd(win: BrowserWindow): string {
  const buf = win.getNativeWindowHandle();
  if (buf.length >= 8) {
    return buf.readBigInt64LE(0).toString();
  }
  return buf.readInt32LE(0).toString();
}

function getTargetWindow(kind: WindowKind): BrowserWindow | null {
  if (kind === 'island') return islandWindow;
  if (kind === 'dock') return dockWindow;
  return desktopWindow;
}

function broadcast(channel: string, payload?: unknown): void {
  const windows = [desktopWindow, islandWindow, dockWindow];
  for (const win of windows) {
    if (win && !win.isDestroyed()) {
      if (payload === undefined) {
        win.webContents.send(channel);
      } else {
        win.webContents.send(channel, payload);
      }
    }
  }
}

function emitToast(
  kind: ToastNotification['kind'],
  title: string,
  subtitle?: string
): void {
  const toast: ToastNotification = {
    id: nextToastId++,
    kind,
    title,
    subtitle,
  };
  broadcast('toast:show', toast);
}

function isEffectiveTaskbarAutoHide(cfg: AppConfig): boolean {
  return (
    cfg.eco.studioEnabled &&
    cfg.dock.enabled &&
    cfg.dock.mode !== 'hidden' &&
    cfg.taskbar.hybridAutoHide
  );
}

function getEffectiveWorkArea(
  display: Pick<DisplayInfo, 'bounds' | 'workArea'>,
  cfg: AppConfig
): { x: number; y: number; width: number; height: number } {
  return isEffectiveTaskbarAutoHide(cfg) ? { ...display.bounds } : { ...display.workArea };
}

function withEffectiveWorkArea(display: DisplayInfo, cfg: AppConfig): DisplayInfo {
  return {
    ...display,
    bounds: { ...display.bounds },
    workArea: getEffectiveWorkArea(display, cfg),
  };
}

function getEffectiveDisplaysPayload(cfg: AppConfig): {
  displays: DisplayInfo[];
  activeDisplay: DisplayInfo;
} {
  const rawDisplays = getAllDisplayInfos();
  const rawActive = getActiveDisplayInfo();
  return {
    displays: rawDisplays.map((d) => withEffectiveWorkArea(d, cfg)),
    activeDisplay: withEffectiveWorkArea(rawActive, cfg),
  };
}

function clearRepositionTimers(): void {
  for (const timer of repositionTimers) {
    clearTimeout(timer);
  }
  repositionTimers = [];
}

function dipRectToPhysicalOnDisplay(
  dip: { x: number; y: number; width: number; height: number },
  display: DisplayInfo
): { x: number; y: number; width: number; height: number } {
  const b = display.bounds;
  const sf =
    Number.isFinite(display.scaleFactor) && display.scaleFactor > 0 ? display.scaleFactor : 1;
  const insetX = Math.min(16, Math.max(1, Math.floor(b.width / 2)));
  const insetY = Math.min(16, Math.max(1, Math.floor(b.height / 2)));
  const anchorDip = {
    x: Math.round(b.x) + insetX,
    y: Math.round(b.y) + insetY,
  };
  const anchorPhys = screen.dipToScreenPoint(anchorDip);
  const physOriginX = Math.round(anchorPhys.x - (anchorDip.x - b.x) * sf);
  const physOriginY = Math.round(anchorPhys.y - (anchorDip.y - b.y) * sf);
  return {
    x: physOriginX + Math.round((dip.x - b.x) * sf),
    y: physOriginY + Math.round((dip.y - b.y) * sf),
    width: Math.round(dip.width * sf),
    height: Math.round(dip.height * sf),
  };
}

function shouldDockWindowExist(cfg: AppConfig): boolean {
  return cfg.eco.studioEnabled && cfg.dock.enabled && cfg.dock.mode !== 'hidden';
}

function getIslandAutoHideState(): IslandAutoHideState {
  return {
    obstructed: islandObstructed,
    peeked: islandPeeked,
  };
}

function shouldAutoHideIsland(): boolean {
  const cfg = store?.getConfig();
  if (cfg && !cfg.eco.studioEnabled) {
    return false;
  }
  const mode = cfg?.islandMode ?? 'smart';
  return mode === 'edge' || (mode === 'smart' && islandObstructed);
}

function isIslandNonInteractiveState(): boolean {
  const cfg = store?.getConfig();
  if (cfg && !cfg.eco.studioEnabled) {
    return true;
  }
  const mode = cfg?.islandMode ?? 'smart';
  if (mode === 'hidden' && !islandExpanded) {
    return true;
  }
  return shouldAutoHideIsland() && !islandExpanded && !islandPeeked;
}

function isIslandVisibleForMusic(): boolean {
  const cfg = store?.getConfig();
  if (!cfg || !cfg.eco.studioEnabled) {
    return false;
  }
  if (islandExpanded) {
    return true;
  }
  if (cfg.islandMode === 'hidden') {
    return false;
  }
  return !isIslandNonInteractiveState();
}

function broadcastIslandAutoHide(): void {
  const payload = getIslandAutoHideState();
  if (islandWindow && !islandWindow.isDestroyed()) {
    islandWindow.webContents.send('island:auto-hide', payload);
  }
}

function stopEdgePollTimer(): void {
  if (edgePollTimer) {
    clearInterval(edgePollTimer);
    edgePollTimer = null;
  }
}

function tickEdgeWatcher(): void {
  if (isQuitting || islandExpanded || !shouldAutoHideIsland()) {
    stopEdgePollTimer();
    return;
  }

  const cfg = store.getConfig();
  const display = getActiveDisplayInfo();
  const wa = getEffectiveWorkArea(display, cfg);
  const centerX = wa.x + wa.width / 2;
  const pt = screen.getCursorScreenPoint();
  const now = Date.now();

  if (!islandPeeked) {
    const inEdgeStrip =
      pt.x >= centerX - EDGE_TRIGGER_HALF_WIDTH &&
      pt.x <= centerX + EDGE_TRIGGER_HALF_WIDTH &&
      pt.y >= wa.y &&
      pt.y <= wa.y + EDGE_TRIGGER_TOP_PX;

    if (inEdgeStrip) {
      if (edgeHoverSince === null) {
        edgeHoverSince = now;
        edgeHoverStartX = pt.x;
      } else if (Math.abs(pt.x - edgeHoverStartX) > EDGE_TRIGGER_MAX_DRIFT_X) {
        edgeHoverSince = now;
        edgeHoverStartX = pt.x;
      } else if (now - edgeHoverSince >= EDGE_TRIGGER_DWELL_MS) {
        islandPeeked = true;
        edgeHoverSince = null;
        peekLeaveSince = null;
        if (islandWindow && !islandWindow.isDestroyed()) {
          islandWindow.setIgnoreMouseEvents(false);
        }
        broadcastIslandAutoHide();
        syncAudioStreamState();
      }
    } else {
      edgeHoverSince = null;
    }
    return;
  }

  const inPeekCorridor =
    pt.x >= centerX - PEEK_CORRIDOR_HALF_WIDTH &&
    pt.x <= centerX + PEEK_CORRIDOR_HALF_WIDTH &&
    pt.y >= wa.y &&
    pt.y <= wa.y + PEEK_CORRIDOR_HEIGHT;

  if (inPeekCorridor) {
    peekLeaveSince = null;
  } else if (peekLeaveSince === null) {
    peekLeaveSince = now;
  } else if (now - peekLeaveSince >= PEEK_LEAVE_DELAY_MS) {
    islandPeeked = false;
    peekLeaveSince = null;
    edgeHoverSince = null;
    if (islandWindow && !islandWindow.isDestroyed()) {
      islandWindow.setIgnoreMouseEvents(true, { forward: true });
    }
    broadcastIslandAutoHide();
    syncAudioStreamState();
  }
}

function syncEdgeWatcher(): void {
  if (isQuitting) {
    stopEdgePollTimer();
    return;
  }

  const needsAutoHide = shouldAutoHideIsland();
  if (!needsAutoHide || islandExpanded) {
    stopEdgePollTimer();
    edgeHoverSince = null;
    peekLeaveSince = null;
    if (!needsAutoHide && islandPeeked) {
      islandPeeked = false;
      broadcastIslandAutoHide();
    }
    if (isIslandNonInteractiveState() && islandWindow && !islandWindow.isDestroyed()) {
      islandWindow.setIgnoreMouseEvents(true, { forward: true });
    }
    return;
  }

  if (isIslandNonInteractiveState() && islandWindow && !islandWindow.isDestroyed()) {
    islandWindow.setIgnoreMouseEvents(true, { forward: true });
  }

  if (!edgePollTimer) {
    edgePollTimer = setInterval(tickEdgeWatcher, EDGE_POLL_INTERVAL_MS);
    edgePollTimer.unref();
  }
}

function shouldAutoHideDock(): boolean {
  const cfg = store?.getConfig();
  if (!cfg || !shouldDockWindowExist(cfg)) {
    return false;
  }
  return cfg.dock.mode === 'smart' && (dockObstructed || fullscreenActive);
}

function isDockNonInteractiveState(): boolean {
  const cfg = store?.getConfig();
  if (!cfg || !shouldDockWindowExist(cfg)) {
    return true;
  }
  if (fullscreenActive) {
    return true;
  }
  if (dockPopoverOpen) {
    return false;
  }
  if (cfg.dock.mode === 'desktop' && dockObstructed) {
    return true;
  }
  if (cfg.dock.mode === 'smart' && dockObstructed && !dockPeeked) {
    return true;
  }
  return false;
}

function stopDockEdgePollTimer(): void {
  if (dockEdgePollTimer) {
    clearInterval(dockEdgePollTimer);
    dockEdgePollTimer = null;
  }
}

function tickDockEdgeWatcher(): void {
  const cfg = store?.getConfig();
  if (isQuitting || !cfg || !shouldAutoHideDock() || !dockWindow || dockWindow.isDestroyed()) {
    stopDockEdgePollTimer();
    return;
  }

  const display = getActiveDisplayInfo();
  const wa = getEffectiveWorkArea(display, cfg);
  const bottomEdge = wa.y + wa.height;
  const dockW = Math.max(360, Math.min(Math.round(wa.width) - 24, DOCK_MAX_WIDTH));
  const halfW = Math.max(180, dockW / 2);
  const centerX = wa.x + wa.width / 2;
  const pt = screen.getCursorScreenPoint();
  const now = Date.now();

  if (fullscreenActive) {
    dockPopoverOpen = false;
    if (dockPeeked) {
      dockPeeked = false;
      dockPeekLeaveSince = null;
      dockEdgeHoverSince = null;
      if (dockWindow && !dockWindow.isDestroyed()) {
        dockWindow.setIgnoreMouseEvents(true, { forward: true });
      }
      ecoManager?.setDockPeeked(false);
    }
    dockEdgeHoverSince = null;
    return;
  }

  if (dockPopoverOpen) {
    dockPeekLeaveSince = null;
    if (!dockPeeked) {
      dockPeeked = true;
      ecoManager?.setDockPeeked(true);
    }
    return;
  }

  if (!dockPeeked) {
    const inBottomStrip =
      pt.x >= centerX - halfW &&
      pt.x <= centerX + halfW &&
      pt.y >= bottomEdge - DOCK_EDGE_TRIGGER_BOTTOM_PX &&
      pt.y <= bottomEdge + 2;

    if (inBottomStrip) {
      if (dockEdgeHoverSince === null) {
        dockEdgeHoverSince = now;
        dockEdgeHoverStartX = pt.x;
      } else if (Math.abs(pt.x - dockEdgeHoverStartX) > DOCK_EDGE_MAX_DRIFT_X) {
        dockEdgeHoverSince = now;
        dockEdgeHoverStartX = pt.x;
      } else if (now - dockEdgeHoverSince >= DOCK_EDGE_DWELL_MS) {
        dockPeeked = true;
        dockEdgeHoverSince = null;
        dockPeekLeaveSince = null;
        ecoManager?.setDockPeeked(true);
      }
    } else {
      dockEdgeHoverSince = null;
    }
    return;
  }

  const inPeekCorridor =
    pt.x >= centerX - halfW - 24 &&
    pt.x <= centerX + halfW + 24 &&
    pt.y >= bottomEdge - DOCK_PEEK_CORRIDOR_HEIGHT &&
    pt.y <= bottomEdge + 2;

  if (inPeekCorridor) {
    dockPeekLeaveSince = null;
  } else if (dockPeekLeaveSince === null) {
    dockPeekLeaveSince = now;
  } else if (now - dockPeekLeaveSince >= DOCK_PEEK_LEAVE_DELAY_MS) {
    dockPeeked = false;
    dockPeekLeaveSince = null;
    dockEdgeHoverSince = null;
    if (dockWindow && !dockWindow.isDestroyed()) {
      dockWindow.setIgnoreMouseEvents(true, { forward: true });
    }
    ecoManager?.setDockPeeked(false);
  }
}

function syncDockEdgeWatcher(): void {
  if (isQuitting) {
    stopDockEdgePollTimer();
    return;
  }

  const needsAutoHide = shouldAutoHideDock();
  if (!needsAutoHide) {
    stopDockEdgePollTimer();
    dockEdgeHoverSince = null;
    dockPeekLeaveSince = null;
    if (dockPeeked && !dockPopoverOpen) {
      dockPeeked = false;
      ecoManager?.setDockPeeked(false);
    }
    if (isDockNonInteractiveState() && dockWindow && !dockWindow.isDestroyed()) {
      dockWindow.setIgnoreMouseEvents(true, { forward: true });
    }
    return;
  }

  if (isDockNonInteractiveState() && dockWindow && !dockWindow.isDestroyed()) {
    dockWindow.setIgnoreMouseEvents(true, { forward: true });
  }

  if (!dockEdgePollTimer) {
    dockEdgePollTimer = setInterval(tickDockEdgeWatcher, DOCK_POLL_INTERVAL_MS);
    dockEdgePollTimer.unref();
  }
}

function computeDockDipBounds(
  display: DisplayInfo,
  cfg: AppConfig
): { x: number; y: number; width: number; height: number } {
  const wa = getEffectiveWorkArea(display, cfg);
  const width = Math.max(360, Math.min(Math.round(wa.width) - 24, DOCK_MAX_WIDTH));
  const height = DOCK_HEIGHT;
  const x = Math.round(wa.x + (wa.width - width) / 2);
  const y = Math.round(wa.y + wa.height - height);
  return { x, y, width, height };
}

function syncWorkspaceZones(display: DisplayInfo): void {
  if (!bridge) return;
  const cfg = store?.getConfig();
  const wa = cfg ? getEffectiveWorkArea(display, cfg) : display.workArea;
  const b = display.bounds;

  const islandZoneW = Math.min(wa.width, ISLAND_OBSTRUCTION_ZONE_WIDTH);
  const islandZoneDip = {
    x: Math.round(wa.x + (wa.width - islandZoneW) / 2),
    y: Math.round(wa.y),
    width: Math.round(islandZoneW),
    height: ISLAND_OBSTRUCTION_ZONE_HEIGHT,
  };

  const dockZoneW = Math.min(wa.width, DOCK_OBSTRUCTION_ZONE_WIDTH);
  const dockBottom = wa.y + wa.height;
  const dockZoneDip = {
    x: Math.round(wa.x + (wa.width - dockZoneW) / 2),
    y: Math.round(dockBottom - DOCK_OBSTRUCTION_ZONE_HEIGHT),
    width: Math.round(dockZoneW),
    height: DOCK_OBSTRUCTION_ZONE_HEIGHT,
  };

  const physDisplay = dipRectToPhysicalOnDisplay(
    {
      x: Math.round(b.x),
      y: Math.round(b.y),
      width: Math.round(b.width),
      height: Math.round(b.height),
    },
    display
  );
  const physIsland = dipRectToPhysicalOnDisplay(islandZoneDip, display);
  const physDock = dipRectToPhysicalOnDisplay(dockZoneDip, display);

  bridge.setWorkspaceZones({
    desktopHwnd,
    islandHwnd,
    dockHwnd,
    displayBounds: {
      left: physDisplay.x,
      top: physDisplay.y,
      right: physDisplay.x + physDisplay.width,
      bottom: physDisplay.y + physDisplay.height,
    },
    islandZone: {
      left: physIsland.x,
      top: physIsland.y,
      right: physIsland.x + physIsland.width,
      bottom: physIsland.y + physIsland.height,
    },
    dockZone: {
      left: physDock.x,
      top: physDock.y,
      right: physDock.x + physDock.width,
      bottom: physDock.y + physDock.height,
    },
  });
}

function syncTelemetryCadence(force = false): void {
  if (!bridge || !ecoManager) return;
  const policy = ecoManager.getTelemetryPolicy();
  if (
    !force &&
    lastTelemetryIntervalMs === policy.intervalMs &&
    lastTelemetryPaused === policy.paused
  ) {
    return;
  }
  lastTelemetryIntervalMs = policy.intervalMs;
  lastTelemetryPaused = policy.paused;
  bridge.setTelemetryInterval(policy.intervalMs, policy.paused);
}

function syncAudioStreamState(force = false): void {
  if (!bridge || !ecoManager) return;
  const mediaPlaying = latestMedia?.status === 'Playing';
  const allowed = ecoManager.isAudioAllowed(isIslandVisibleForMusic());
  const shouldStream = mediaPlaying && allowed;

  if (shouldStream) {
    if (audioDisableTimer) {
      clearTimeout(audioDisableTimer);
      audioDisableTimer = null;
    }
    if (force || !audioStreamEnabled) {
      audioStreamEnabled = true;
      bridge.setAudioStream(true);
    }
    return;
  }

  // Stop immediately when Eco/Studio explicitly disallows audio; debounce 3s when media pauses
  if (!allowed) {
    if (audioDisableTimer) {
      clearTimeout(audioDisableTimer);
      audioDisableTimer = null;
    }
    if (force || audioStreamEnabled) {
      audioStreamEnabled = false;
      bridge.setAudioStream(false);
    }
    return;
  }

  if (audioStreamEnabled && !audioDisableTimer) {
    audioDisableTimer = setTimeout(() => {
      audioDisableTimer = null;
      const stillPlaying = latestMedia?.status === 'Playing';
      const stillAllowed = ecoManager.isAudioAllowed(isIslandVisibleForMusic());
      if (!stillPlaying || !stillAllowed) {
        audioStreamEnabled = false;
        bridge.setAudioStream(false);
      }
    }, 3000);
  }
}

function syncDockTracking(force = false): void {
  if (!bridge || !store) return;
  const cfg = store.getConfig();
  const shouldTrack = shouldDockWindowExist(cfg);
  if (!force && lastDockTrackingEnabled === shouldTrack) {
    return;
  }
  lastDockTrackingEnabled = shouldTrack;
  bridge.setDockTracking(shouldTrack);
  if (shouldTrack) {
    bridge.requestDockApps();
    bridge.requestSystemStatus();
  }
}

function syncTaskbarConfig(force = false): void {
  if (!bridge || !store) return;
  const cfg = store.getConfig();

  if (!cfg.eco.studioEnabled) {
    if (taskbarModifiedInSession) {
      bridge.restoreTaskbar();
      lastTaskbarSignature = 'restored';
    }
    return;
  }

  const effectiveAutoHide = isEffectiveTaskbarAutoHide(cfg);
  const { style, centerAlign, compactSearch } = cfg.taskbar;
  const isAllDefault =
    !effectiveAutoHide && style === 'default' && !centerAlign && !compactSearch;

  if (isAllDefault && !taskbarModifiedInSession) {
    return;
  }

  const signature = `${effectiveAutoHide}|${style}|${centerAlign}|${compactSearch}`;
  if (!force && signature === lastTaskbarSignature) {
    return;
  }
  lastTaskbarSignature = signature;

  if (isAllDefault && taskbarModifiedInSession) {
    bridge.restoreTaskbar();
    taskbarModifiedInSession = false;
    return;
  }

  taskbarModifiedInSession = true;
  bridge.configureTaskbar(effectiveAutoHide, style, centerAlign, compactSearch);
}

function applyDockWindowBounds(display: DisplayInfo): void {
  if (!dockWindow || dockWindow.isDestroyed()) return;
  const cfg = store.getConfig();
  const dip = computeDockDipBounds(display, cfg);
  const topMost = cfg.dock.mode !== 'desktop';
  dockWindow.setBounds(dip);
  if (topMost) {
    dockWindow.setAlwaysOnTop(true, 'screen-saver');
  } else {
    dockWindow.setAlwaysOnTop(false);
  }
  if (dockHwnd) {
    const phys = screen.dipToScreenRect(dockWindow, dip);
    bridge?.setWindowBounds(dockHwnd, phys.x, phys.y, phys.width, phys.height, topMost);
    bridge?.stripChrome(dockHwnd, topMost);
    if (!topMost) {
      bridge?.keepBottom(dockHwnd);
    }
  }
}

function createDockWindow(display: DisplayInfo, target: RendererTarget): void {
  if (dockWindow && !dockWindow.isDestroyed()) return;
  const cfg = store.getConfig();
  const dip = computeDockDipBounds(display, cfg);
  const topMost = cfg.dock.mode !== 'desktop';
  const preloadPath = path.join(__dirname, 'preload.js');

  dockWindow = new BrowserWindow({
    title: '',
    x: dip.x,
    y: dip.y,
    width: dip.width,
    height: dip.height,
    transparent: true,
    frame: false,
    thickFrame: false,
    roundedCorners: false,
    backgroundMaterial: 'none',
    focusable: false,
    fullscreenable: false,
    autoHideMenuBar: true,
    skipTaskbar: true,
    hasShadow: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    alwaysOnTop: topMost,
    show: false,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
    },
  });

  hardenWindowWebContents(dockWindow, target);
  dockWindow.setMenu(null);
  dockWindow.removeMenu();
  dockWindow.on('page-title-updated', (e) => e.preventDefault());
  if (topMost) {
    dockWindow.setAlwaysOnTop(true, 'screen-saver');
  }
  dockWindow.setIgnoreMouseEvents(true, { forward: true });
  dockHwnd = getWindowHwnd(dockWindow);

  dockWindow.once('ready-to-show', () => {
    if (!dockWindow || dockWindow.isDestroyed()) return;
    const latestCfg = store.getConfig();
    if (!shouldDockWindowExist(latestCfg)) {
      dockWindow.destroy();
      return;
    }
    dockWindow.showInactive();
    dockHwnd = getWindowHwnd(dockWindow);
    applyDockWindowBounds(getActiveDisplayInfo());
    syncWorkspaceZones(getActiveDisplayInfo());
    syncDockEdgeWatcher();
  });

  dockWindow.on('closed', () => {
    dockWindow = null;
    dockHwnd = '';
    dockPopoverOpen = false;
    if (!isQuitting) {
      syncWorkspaceZones(getActiveDisplayInfo());
    }
  });

  void loadWindowRoute(dockWindow, target, '/dock');
}

function syncDockWindowLifecycle(): void {
  if (isQuitting || !store) return;
  const cfg = store.getConfig();
  const activeDisplay = getActiveDisplayInfo();

  if (shouldDockWindowExist(cfg)) {
    if (!dockWindow || dockWindow.isDestroyed()) {
      if (cachedRendererTarget) {
        createDockWindow(activeDisplay, cachedRendererTarget);
      }
    } else {
      applyDockWindowBounds(activeDisplay);
      if (!dockWindow.isVisible()) {
        dockWindow.showInactive();
      }
    }
  } else if (dockWindow && !dockWindow.isDestroyed()) {
    const winToDestroy = dockWindow;
    dockWindow = null;
    dockHwnd = '';
    dockPopoverOpen = false;
    winToDestroy.destroy();
    if (dockPeeked) {
      dockPeeked = false;
      ecoManager?.setDockPeeked(false);
    }
  }

  syncWorkspaceZones(activeDisplay);
  syncDockTracking();
  syncDockEdgeWatcher();
}

function syncIslandWindowVisibility(): void {
  if (isQuitting || !store || !islandWindow || islandWindow.isDestroyed()) return;
  const cfg = store.getConfig();
  const shouldShow =
    cfg.eco.studioEnabled && (cfg.islandMode !== 'hidden' || islandExpanded);

  if (shouldShow) {
    if (!islandWindow.isVisible()) {
      islandWindow.showInactive();
      islandWindow.setAlwaysOnTop(true, 'screen-saver');
      if (islandHwnd) {
        bridge?.stripChrome(islandHwnd, true);
      }
    }
  } else {
    islandWindow.setIgnoreMouseEvents(true, { forward: true });
    if (islandWindow.isVisible()) {
      islandWindow.hide();
    }
  }
}

function openControlCenter(): void {
  const cfg = store?.getConfig();
  if (cfg && !cfg.eco.studioEnabled) {
    void handleToggleStudio();
  }
  if (islandWindow && !islandWindow.isDestroyed()) {
    islandExpanded = true;
    islandPeeked = false;
    syncEdgeWatcher();
    syncAudioStreamState();
    syncIslandWindowVisibility();
    islandWindow.setAlwaysOnTop(true, 'screen-saver');
    islandWindow.setIgnoreMouseEvents(false);
    islandWindow.webContents.send('open-settings');
  }
}

function applyWindowBoundsForDisplay(display: DisplayInfo): void {
  const cfg = store.getConfig();
  const wa = getEffectiveWorkArea(display, cfg);

  if (desktopWindow && !desktopWindow.isDestroyed()) {
    const desktopDip = {
      x: Math.round(wa.x),
      y: Math.round(wa.y),
      width: Math.round(wa.width),
      height: Math.round(wa.height),
    };
    desktopWindow.setBounds(desktopDip);
    if (desktopHwnd) {
      const phys = screen.dipToScreenRect(desktopWindow, desktopDip);
      bridge?.setWindowBounds(
        desktopHwnd,
        phys.x,
        phys.y,
        phys.width,
        phys.height,
        false
      );
      bridge?.stripChrome(desktopHwnd, false);
    }
  }

  if (islandWindow && !islandWindow.isDestroyed()) {
    const islandDip = {
      x: Math.round(wa.x + (wa.width - ISLAND_WIDTH) / 2),
      y: Math.round(wa.y + ISLAND_TOP_OFFSET),
      width: ISLAND_WIDTH,
      height: ISLAND_HEIGHT,
    };
    islandWindow.setBounds(islandDip);
    islandWindow.setAlwaysOnTop(true, 'screen-saver');
    if (islandHwnd) {
      const phys = screen.dipToScreenRect(islandWindow, islandDip);
      bridge?.setWindowBounds(
        islandHwnd,
        phys.x,
        phys.y,
        phys.width,
        phys.height,
        true
      );
      bridge?.stripChrome(islandHwnd, true);
    }
  }

  if (dockWindow && !dockWindow.isDestroyed()) {
    applyDockWindowBounds(display);
  }

  syncWorkspaceZones(display);
}

function positionWindowsForDisplay(display: DisplayInfo): void {
  clearRepositionTimers();
  applyWindowBoundsForDisplay(display);

  // Reinforce bounds at 120ms and 280ms so Windows WM_DPICHANGED (100% <-> 150%) settles cleanly
  for (const delayMs of [120, 280]) {
    const timer = setTimeout(() => {
      repositionTimers = repositionTimers.filter((t) => t !== timer);
      if (!isQuitting) {
        applyWindowBoundsForDisplay(display);
        if (desktopHwnd && store.getConfig().eco.studioEnabled) {
          bridge?.keepBottom(desktopHwnd);
        }
      }
    }, delayMs);
    timer.unref();
    repositionTimers.push(timer);
  }
}

function refreshDisplaysAndLayouts(): { displays: DisplayInfo[]; activeDisplay: DisplayInfo } {
  const activeRaw = getActiveDisplayInfo();

  if (store.getConfig().activeDisplayId !== activeRaw.id) {
    store.updateConfig({ activeDisplayId: activeRaw.id });
  }
  const cfg = store.getConfig();
  const effectiveArea = getEffectiveWorkArea(activeRaw, cfg);
  store.ensureDisplayLayout(String(activeRaw.id), effectiveArea);
  positionWindowsForDisplay(activeRaw);

  const latestCfg = store.getConfig();
  const { displays, activeDisplay } = getEffectiveDisplaysPayload(latestCfg);
  trayManager?.updateMenu(latestCfg, displays, activeDisplay);
  broadcast('displays:changed', { displays, activeDisplay });
  broadcast('config:changed', latestCfg);

  if (desktopHwnd && latestCfg.eco.studioEnabled) {
    bridge?.keepBottom(desktopHwnd);
  }
  return { displays, activeDisplay };
}

function switchMonitor(displayId: number): void {
  const rawDisplays = getAllDisplayInfos();
  const target = rawDisplays.find((d) => d.id === displayId);
  if (!target) return;

  store.updateConfig({ activeDisplayId: target.id });
  const cfg = store.getConfig();
  store.ensureDisplayLayout(String(target.id), getEffectiveWorkArea(target, cfg));
  positionWindowsForDisplay(target);

  const latestCfg = store.getConfig();
  const displays = rawDisplays.map((d) => withEffectiveWorkArea(d, latestCfg));
  const activeDisplay = withEffectiveWorkArea(target, latestCfg);
  trayManager?.updateMenu(latestCfg, displays, activeDisplay);
  broadcast('displays:changed', { displays, activeDisplay });
  broadcast('config:changed', latestCfg);

  if (desktopHwnd && latestCfg.eco.studioEnabled) {
    bridge?.keepBottom(desktopHwnd);
    setTimeout(() => {
      if (!isQuitting && desktopHwnd && store.getConfig().eco.studioEnabled) {
        bridge?.keepBottom(desktopHwnd);
      }
    }, 80).unref();
  }
}

async function refreshWeatherData(force = false): Promise<void> {
  const version = ++weatherRequestVersion;
  const city = store.getConfig().city;
  const key = makeCityKey(city);
  if (key !== latestWeatherCity) {
    latestWeatherCity = key;
    if (latestWeather) {
      latestWeather = null;
      broadcast('weather:changed', null);
    }
  }
  const weather = await weatherService.getWeather(city, force);
  if (weather && version === weatherRequestVersion && key === makeCityKey(store.getConfig().city)) {
    latestWeather = weather;
    broadcast('weather:changed', weather);
  }
}

function findBuiltIndexHtml(): string | null {
  const candidates = [
    path.join(__dirname, '..', 'dist', 'index.html'),
    path.join(app.getAppPath(), 'dist', 'index.html'),
    path.join(__dirname, '..', '..', 'dist', 'index.html'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

function hardenWindowWebContents(win: BrowserWindow, target: RendererTarget): void {
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-frame-navigate', (event) => {
    if (!event.isMainFrame || !isTrustedRendererUrl(target, event.url)) event.preventDefault();
  });
  win.webContents.on('will-redirect', (event) => {
    if (!event.isMainFrame || !isTrustedRendererUrl(target, event.url)) event.preventDefault();
  });
}

async function loadWindowRoute(
  win: BrowserWindow,
  target: RendererTarget,
  hashPath: '/desktop' | '/island' | '/dock'
): Promise<void> {
  if (target.kind === 'url') {
    await win.loadURL(`${target.baseUrl}/#${hashPath}`);
  } else {
    await win.loadFile(target.filePath, { hash: hashPath });
  }
}

function syncStudioWindowsVisibility(studioEnabled: boolean): void {
  if (studioEnabled) {
    if (desktopWindow && !desktopWindow.isDestroyed()) {
      desktopWindow.showInactive();
      if (desktopHwnd) {
        bridge?.pinDesktop(desktopHwnd);
      }
    }
    syncIslandWindowVisibility();
    positionWindowsForDisplay(getActiveDisplayInfo());
  } else {
    islandExpanded = false;
    islandPeeked = false;
    dockPeeked = false;
    dockPopoverOpen = false;
    stopEdgePollTimer();
    stopDockEdgePollTimer();
    ecoManager?.setDockPeeked(false);
    if (desktopWindow && !desktopWindow.isDestroyed()) {
      desktopWindow.hide();
    }
    if (islandWindow && !islandWindow.isDestroyed()) {
      islandWindow.hide();
    }
  }

  syncDockWindowLifecycle();
  syncTaskbarConfig();
  syncTelemetryCadence();
  syncAudioStreamState();
  syncEdgeWatcher();
}

function handleApplyConfigSideEffects(prevConfig: AppConfig, updated: AppConfig): void {
  if (updated.eco.performanceMode !== 'ultraLight') {
    lastActivePerformanceMode = updated.eco.performanceMode;
  }

  const rawActiveDisplay = getActiveDisplayInfo();
  const effectiveAutoHideChanged =
    isEffectiveTaskbarAutoHide(prevConfig) !== isEffectiveTaskbarAutoHide(updated);
  if (effectiveAutoHideChanged) {
    store.ensureDisplayLayout(
      String(rawActiveDisplay.id),
      getEffectiveWorkArea(rawActiveDisplay, updated)
    );
  }

  const currentCfg = store.getConfig();
  const { displays, activeDisplay } = getEffectiveDisplaysPayload(currentCfg);
  trayManager?.updateMenu(currentCfg, displays, activeDisplay);
  if (effectiveAutoHideChanged) {
    broadcast('displays:changed', { displays, activeDisplay });
  }
  broadcast('config:changed', currentCfg);

  ecoManager?.setEcoConfig(currentCfg.eco);

  if (currentCfg.eco.studioEnabled !== prevConfig.eco.studioEnabled) {
    syncStudioWindowsVisibility(currentCfg.eco.studioEnabled);
  } else {
    const dockChanged =
      currentCfg.dock.enabled !== prevConfig.dock.enabled ||
      currentCfg.dock.mode !== prevConfig.dock.mode;
    const taskbarChanged =
      currentCfg.taskbar.hybridAutoHide !== prevConfig.taskbar.hybridAutoHide ||
      currentCfg.taskbar.style !== prevConfig.taskbar.style ||
      currentCfg.taskbar.centerAlign !== prevConfig.taskbar.centerAlign ||
      currentCfg.taskbar.compactSearch !== prevConfig.taskbar.compactSearch;

    if (dockChanged || taskbarChanged) {
      syncTaskbarConfig();
      syncDockWindowLifecycle();
      if (effectiveAutoHideChanged) {
        positionWindowsForDisplay(rawActiveDisplay);
      }
    }
  }

  if (currentCfg.islandMode !== prevConfig.islandMode) {
    if (currentCfg.islandMode === 'hidden') {
      islandExpanded = false;
      islandPeeked = false;
      edgeHoverSince = null;
      peekLeaveSince = null;
    } else if (currentCfg.islandMode === 'always') {
      islandPeeked = false;
    }
    syncIslandWindowVisibility();
    broadcastIslandAutoHide();
    syncEdgeWatcher();
    syncAudioStreamState();
  }

  if (makeCityKey(currentCfg.city) !== makeCityKey(prevConfig.city)) {
    void refreshWeatherData(true);
  }
}

function handleApplyScene(scene: BuiltinSceneId): AppConfig {
  const prevConfig = store.getConfig();
  const activeDisplay = getActiveDisplayInfo();
  const updated = store.applyScene(
    String(activeDisplay.id),
    getEffectiveWorkArea(activeDisplay, prevConfig),
    scene
  );
  handleApplyConfigSideEffects(prevConfig, updated);

  const preset = SCENE_PRESETS[scene];
  emitToast('scene', `Chế độ ${preset.name}`, preset.labelVi);
  return store.getConfig();
}

function handleRestoreTaskbar(): void {
  const prevConfig = store.getConfig();
  bridge?.restoreTaskbar();
  taskbarModifiedInSession = false;
  lastTaskbarSignature = '';

  const updated = store.updateConfig({
    taskbar: {
      hybridAutoHide: false,
      style: 'default',
      centerAlign: false,
      compactSearch: false,
    },
  });
  handleApplyConfigSideEffects(prevConfig, updated);
  emitToast('taskbar', 'Đã khôi phục Taskbar gốc', 'Windows 11 mặc định');
}

function handleToggleStudio(): boolean {
  const prevConfig = store.getConfig();
  const nextEnabled = !prevConfig.eco.studioEnabled;
  const updated = store.updateConfig({
    eco: {
      ...prevConfig.eco,
      studioEnabled: nextEnabled,
    },
  });
  handleApplyConfigSideEffects(prevConfig, updated);
  if (nextEnabled) {
    emitToast('studio', 'Desktop Studio đã bật', 'Ctrl+Alt+D để ẩn nhanh');
  } else {
    emitToast('studio', 'Desktop Studio đã ẩn', 'Ctrl+Alt+D để bật lại');
  }
  return nextEnabled;
}

function handleToggleEco(): PerformanceMode {
  const prevConfig = store.getConfig();
  const current = prevConfig.eco.performanceMode;
  let nextMode: PerformanceMode;
  if (current === 'ultraLight') {
    nextMode = lastActivePerformanceMode;
  } else {
    lastActivePerformanceMode = current;
    nextMode = 'ultraLight';
  }

  const updated = store.updateConfig({
    eco: {
      ...prevConfig.eco,
      performanceMode: nextMode,
    },
  });
  handleApplyConfigSideEffects(prevConfig, updated);

  const title =
    nextMode === 'ultraLight'
      ? 'Siêu nhẹ (Eco) đã bật'
      : nextMode === 'epic'
        ? 'Chế độ Hoành tráng'
        : 'Chế độ Cân bằng';
  const subtitle =
    nextMode === 'ultraLight'
      ? 'Canvas 0 FPS • Tiết kiệm pin tối đa'
      : 'Khôi phục hiệu ứng Liquid Glass';
  emitToast('eco', title, subtitle);
  return nextMode;
}

function createWindows(activeDisplay: DisplayInfo, target: RendererTarget): void {
  const cfg = store.getConfig();
  const wa = getEffectiveWorkArea(activeDisplay, cfg);
  const preloadPath = path.join(__dirname, 'preload.js');
  const studioEnabled = cfg.eco.studioEnabled;

  desktopWindow = new BrowserWindow({
    title: '',
    x: Math.round(wa.x),
    y: Math.round(wa.y),
    width: Math.round(wa.width),
    height: Math.round(wa.height),
    transparent: true,
    frame: false,
    thickFrame: false,
    roundedCorners: false,
    backgroundMaterial: 'none',
    focusable: false,
    fullscreenable: false,
    autoHideMenuBar: true,
    skipTaskbar: true,
    hasShadow: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    show: false,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
    },
  });

  hardenWindowWebContents(desktopWindow, target);
  desktopWindow.setMenu(null);
  desktopWindow.removeMenu();
  desktopWindow.on('page-title-updated', (e) => e.preventDefault());
  desktopWindow.setIgnoreMouseEvents(true, { forward: true });
  desktopHwnd = getWindowHwnd(desktopWindow);

  desktopWindow.once('ready-to-show', () => {
    if (!desktopWindow || desktopWindow.isDestroyed()) return;
    desktopHwnd = getWindowHwnd(desktopWindow);
    if (store.getConfig().eco.studioEnabled) {
      desktopWindow.showInactive();
      bridge.pinDesktop(desktopHwnd);
      positionWindowsForDisplay(getActiveDisplayInfo());
    } else {
      syncWorkspaceZones(getActiveDisplayInfo());
    }
  });

  desktopWindow.on('blur', () => {
    if (!isQuitting && desktopHwnd && store.getConfig().eco.studioEnabled) {
      bridge.keepBottom(desktopHwnd);
    }
  });

  desktopWindow.on('closed', () => {
    desktopWindow = null;
    desktopHwnd = '';
  });

  const islandX = Math.round(wa.x + (wa.width - ISLAND_WIDTH) / 2);
  const islandY = Math.round(wa.y + ISLAND_TOP_OFFSET);

  islandWindow = new BrowserWindow({
    title: '',
    x: islandX,
    y: islandY,
    width: ISLAND_WIDTH,
    height: ISLAND_HEIGHT,
    transparent: true,
    frame: false,
    thickFrame: false,
    roundedCorners: false,
    backgroundMaterial: 'none',
    focusable: false,
    fullscreenable: false,
    autoHideMenuBar: true,
    skipTaskbar: true,
    hasShadow: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    alwaysOnTop: true,
    show: false,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
    },
  });

  hardenWindowWebContents(islandWindow, target);
  islandWindow.setMenu(null);
  islandWindow.removeMenu();
  islandWindow.on('page-title-updated', (e) => e.preventDefault());
  islandWindow.setAlwaysOnTop(true, 'screen-saver');
  islandWindow.setIgnoreMouseEvents(true, { forward: true });
  islandHwnd = getWindowHwnd(islandWindow);

  islandWindow.once('ready-to-show', () => {
    if (!islandWindow || islandWindow.isDestroyed()) return;
    islandHwnd = getWindowHwnd(islandWindow);
    syncIslandWindowVisibility();
    syncWorkspaceZones(getActiveDisplayInfo());
    syncEdgeWatcher();
  });

  islandWindow.on('closed', () => {
    islandWindow = null;
    islandHwnd = '';
  });

  void loadWindowRoute(desktopWindow, target, '/desktop');
  void loadWindowRoute(islandWindow, target, '/island');

  if (studioEnabled && shouldDockWindowExist(store.getConfig())) {
    createDockWindow(activeDisplay, target);
  }
}

function isTrustedIpcSender(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
  const target = cachedRendererTarget;
  const frame = event.senderFrame;
  return Boolean(
    target && frame && frame === event.sender.mainFrame &&
    [desktopWindow, islandWindow, dockWindow].some(
      (win) => win && !win.isDestroyed() && win.webContents === event.sender
    ) && isTrustedRendererUrl(target, frame.url)
  );
}

function handleStudioIpc<Args extends unknown[], Result>(
  channel: string,
  handler: (event: IpcMainInvokeEvent, ...args: Args) => Result
): void {
  ipcMain.handle(channel, (event, ...args: Args) => {
    if (!isTrustedIpcSender(event)) throw new Error('Untrusted desktop IPC sender');
    return handler(event, ...args);
  });
}

function onStudioIpc<Args extends unknown[]>(
  channel: string,
  handler: (event: IpcMainEvent, ...args: Args) => void
): void {
  ipcMain.on(channel, (event, ...args: Args) => {
    if (isTrustedIpcSender(event)) handler(event, ...args);
  });
}

function registerIpcHandlers(): void {
  handleStudioIpc('state:get-initial', (): InitialStatePayload => {
    const rawActive = getActiveDisplayInfo();
    const cfg = store.getConfig();
    store.ensureDisplayLayout(String(rawActive.id), getEffectiveWorkArea(rawActive, cfg));
    const latestCfg = store.getConfig();
    const { displays, activeDisplay } = getEffectiveDisplaysPayload(latestCfg);
    return {
      config: latestCfg,
      displays,
      activeDisplay,
      wallpaper: wallpaperManager.getWallpaperInfo(),
      media: latestMedia,
      telemetry: latestTelemetry,
      audio: latestAudio,
      weather: latestWeather,
      pomodoro: store.getPomodoro(),
      islandAutoHide: getIslandAutoHideState(),
      runtime: ecoManager.getState(),
      dockApps: latestDockApps,
      systemStatus: latestSystemStatus,
    };
  });

  handleStudioIpc('config:update', (_event, patch: Partial<AppConfig>): AppConfig => {
    const prevConfig = store.getConfig();
    const updated = store.updateConfig(patch);
    handleApplyConfigSideEffects(prevConfig, updated);
    return store.getConfig();
  });

  handleStudioIpc(
    'widget:update-position',
    (
      _event,
      displayKey: string,
      widgetId: WidgetId,
      pos: Partial<WidgetPosition>
    ): AppConfig => {
      const displays = getAllDisplayInfos();
      const targetDisplay =
        displays.find((d) => String(d.id) === displayKey) ?? getActiveDisplayInfo();
      const updated = store.updateWidgetPosition(
        displayKey,
        widgetId,
        pos,
        getEffectiveWorkArea(targetDisplay, store.getConfig())
      );
      broadcast('config:changed', updated);
      return updated;
    }
  );

  handleStudioIpc('layout:reset', (_event, preset?: LayoutPreset): AppConfig => {
    const activeDisplay = getActiveDisplayInfo();
    const updated = store.resetLayout(
      String(activeDisplay.id),
      getEffectiveWorkArea(activeDisplay, store.getConfig()),
      preset ?? 'showcase'
    );
    broadcast('config:changed', updated);
    return updated;
  });

  handleStudioIpc('scene:apply', (_event, scene: BuiltinSceneId): AppConfig => {
    return handleApplyScene(scene);
  });

  handleStudioIpc('dock:pick-app', async (): Promise<DockPinnedItem | null> => {
    const parentWin =
      islandWindow && !islandWindow.isDestroyed() && islandWindow.isVisible()
        ? islandWindow
        : undefined;
    const options: Electron.OpenDialogOptions = {
      title: 'Chọn ứng dụng để ghim lên Liquid Dock',
      properties: ['openFile'],
      filters: [
        { name: 'Ứng dụng Windows', extensions: ['exe', 'lnk'] },
        { name: 'Tất cả tệp', extensions: ['*'] },
      ],
    };
    const result = parentWin
      ? await dialog.showOpenDialog(parentWin, options)
      : await dialog.showOpenDialog(options);

    if (result.canceled || result.filePaths.length === 0) {
      return null;
    }

    const pickedPath = result.filePaths[0];
    const baseName = path.basename(pickedPath, path.extname(pickedPath)).trim() || 'App';
    return {
      id: `custom-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      name: baseName,
      targetPath: pickedPath,
    };
  });

  handleStudioIpc('taskbar:restore', async (): Promise<void> => {
    handleRestoreTaskbar();
  });

  handleStudioIpc('studio:toggle', async (): Promise<boolean> => {
    return handleToggleStudio();
  });

  handleStudioIpc('eco:toggle', async (): Promise<PerformanceMode> => {
    return handleToggleEco();
  });

  handleStudioIpc('monitor:switch', (_event, displayId: number): void => {
    switchMonitor(displayId);
  });

  handleStudioIpc('weather:search-city', (_event, query: string) => {
    return weatherService.searchCity(query);
  });

  handleStudioIpc(
    'weather:select-city',
    async (
      _event,
      city: { name: string; country: string; lat: number; lon: number }
    ): Promise<void> => {
      const updated = store.updateConfig({ city });
      const { displays, activeDisplay } = getEffectiveDisplaysPayload(updated);
      trayManager.updateMenu(updated, displays, activeDisplay);
      broadcast('config:changed', updated);
      await refreshWeatherData(true);
    }
  );

  handleStudioIpc('weather:refresh', async (): Promise<void> => {
    await refreshWeatherData(true);
  });

  onStudioIpc(
    'media:action',
    (_event, action: 'playPause' | 'next' | 'prev' | 'seek', positionSec?: number) => {
      bridge.sendMediaAction(action, positionSec);
    }
  );

  onStudioIpc('audio:set-volume', (_event, level?: number, mute?: boolean) => {
    bridge.sendVolume(level, mute);
  });

  onStudioIpc('processes:request', () => {
    bridge.requestProcesses();
  });

  onStudioIpc(
    'dock:action',
    (
      _event,
      action: 'activate' | 'focus' | 'launch' | 'close' | 'openStart',
      payload?: DockActionPayload
    ) => {
      switch (action) {
        case 'activate':
          bridge.dockActivate(payload?.hwnd, payload?.exePath, payload?.args, payload?.acknowledgeAttention);
          break;
        case 'focus':
          if (payload?.hwnd) {
            bridge.dockFocus(payload.hwnd, payload.acknowledgeAttention);
          }
          break;
        case 'launch':
          if (payload?.exePath) {
            bridge.dockLaunch(payload.exePath, payload.args);
          }
          break;
        case 'close':
          if (payload?.hwnd) {
            bridge.dockClose(payload.hwnd);
          }
          break;
        case 'openStart':
          bridge.dockOpenStart();
          break;
      }
    }
  );

  onStudioIpc('dock:request-apps', () => {
    bridge.requestDockApps();
  });

  onStudioIpc('dock:set-popover-open', (_event, open: boolean) => {
    const nextOpen = Boolean(open);
    if (dockPopoverOpen === nextOpen) return;
    dockPopoverOpen = nextOpen;
    if (nextOpen && !fullscreenActive) {
      dockPeekLeaveSince = null;
      if (shouldAutoHideDock() && !dockPeeked) {
        dockPeeked = true;
        ecoManager?.setDockPeeked(true);
      }
    } else {
      syncDockEdgeWatcher();
    }
  });

  onStudioIpc(
    'system:control',
    (_event, action: SystemControlAction, value?: number) => {
      bridge.systemControl(action, value);
      if (action === 'peekTaskbar') {
        emitToast(
          'taskbar',
          'Đã hiện tạm Taskbar Windows (8 giây)',
          'Tự động ẩn lại sau 8 giây'
        );
      }
    }
  );

  onStudioIpc('system:request-status', () => {
    bridge.requestSystemStatus();
  });

  onStudioIpc(
    'window:set-ignore-mouse',
    (_event, windowKind: WindowKind, ignore: boolean) => {
      const targetWin = getTargetWindow(windowKind);
      if (!targetWin || targetWin.isDestroyed()) return;
      if (windowKind === 'island' && !ignore && isIslandNonInteractiveState()) {
        targetWin.setIgnoreMouseEvents(true, { forward: true });
        return;
      }
      if (windowKind === 'dock' && !ignore && isDockNonInteractiveState()) {
        targetWin.setIgnoreMouseEvents(true, { forward: true });
        return;
      }
      if (ignore) {
        targetWin.setIgnoreMouseEvents(true, { forward: true });
      } else {
        targetWin.setIgnoreMouseEvents(false);
      }
    }
  );

  onStudioIpc('island:set-expanded', (event, expanded: boolean) => {
    const nextExpanded = Boolean(expanded);
    if (
      nextExpanded &&
      islandWindow &&
      !islandWindow.isDestroyed() &&
      event.sender !== islandWindow.webContents
    ) {
      openControlCenter();
      return;
    }
    if (islandExpanded === nextExpanded) return;
    islandExpanded = nextExpanded;
    if (!nextExpanded) {
      islandPeeked = false;
      edgeHoverSince = null;
      peekLeaveSince = null;
      broadcastIslandAutoHide();
    }
    syncIslandWindowVisibility();
    syncEdgeWatcher();
    syncAudioStreamState();
  });

  onStudioIpc(
    'window:set-focusable',
    (_event, windowKind: WindowKind, focusable: boolean) => {
      const targetWin = getTargetWindow(windowKind);
      if (!targetWin || targetWin.isDestroyed()) return;
      const topMost =
        windowKind === 'island'
          ? true
          : windowKind === 'dock'
            ? store.getConfig().dock.mode !== 'desktop'
            : false;
      const hwnd =
        windowKind === 'island'
          ? islandHwnd || getWindowHwnd(targetWin)
          : windowKind === 'dock'
            ? dockHwnd || getWindowHwnd(targetWin)
            : desktopHwnd || getWindowHwnd(targetWin);

      targetWin.setFocusable(focusable);
      if (hwnd) {
        bridge.stripChrome(hwnd, topMost);
      }

      if (focusable) {
        targetWin.focus();
      } else {
        targetWin.blur();
        if (windowKind === 'desktop' && hwnd) {
          bridge.keepBottom(hwnd);
        } else if (windowKind === 'island') {
          targetWin.setAlwaysOnTop(true, 'screen-saver');
          if (hwnd) {
            bridge.stripChrome(hwnd, true);
          }
        } else if (windowKind === 'dock') {
          if (topMost) {
            targetWin.setAlwaysOnTop(true, 'screen-saver');
            if (hwnd) {
              bridge.stripChrome(hwnd, true);
            }
          } else if (hwnd) {
            bridge.keepBottom(hwnd);
          }
        }
      }
    }
  );

  onStudioIpc('pomodoro:update', (_event, nextState: PomodoroState) => {
    const saved = store.savePomodoro(nextState);
    broadcast('pomodoro:changed', saved);
  });

  onStudioIpc('app:open-spotify', () => {
    const appData = process.env.APPDATA || app.getPath('appData');
    const spotifyExe = path.join(appData, 'Spotify', 'Spotify.exe');
    if (fs.existsSync(spotifyExe)) {
      try {
        const child = spawn(spotifyExe, [], {
          detached: true,
          stdio: 'ignore',
          windowsHide: false,
        });
        child.unref();
        return;
      } catch {
        // Fallback to protocol URI below
      }
    }
    void shell.openExternal('spotify:');
  });

  onStudioIpc('app:open-external', (_event, rawUrl: string) => {
    if (typeof rawUrl !== 'string') return;
    const trimmed = rawUrl.trim();
    if (!trimmed || trimmed.length > 2048 || /[\r\n\0]/.test(trimmed)) return;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        if (!parsed.hostname) return;
        void shell.openExternal(parsed.toString());
      } else if (parsed.protocol === 'spotify:' && !/[\s"']/.test(trimmed)) {
        void shell.openExternal(trimmed);
      }
    } catch {
      // Ignore malformed URLs
    }
  });
}

function registerGlobalShortcuts(): void {
  try {
    globalShortcut.register('CommandOrControl+Alt+D', () => {
      handleToggleStudio();
    });
  } catch {
    // Ignore shortcut conflicts
  }
  try {
    globalShortcut.register('CommandOrControl+Alt+E', () => {
      handleToggleEco();
    });
  } catch {
    // Ignore shortcut conflicts
  }
}

if (gotSingleInstanceLock) {
  app.on('second-instance', () => {
    if (store) openControlCenter();
  });

  app.on('window-all-closed', () => {
    if (!isQuitting) {
      app.quit();
    }
  });

  app.on('will-quit', () => {
    try {
      globalShortcut.unregisterAll();
    } catch {
      // ignore
    }
  });

  app.on('before-quit', () => {
    isQuitting = true;
    if (audioDisableTimer) {
      clearTimeout(audioDisableTimer);
      audioDisableTimer = null;
    }
    if (weatherTimer) {
      clearInterval(weatherTimer);
      weatherTimer = null;
    }
    clearRepositionTimers();
    stopEdgePollTimer();
    stopDockEdgePollTimer();
    ecoManager?.dispose();
    wallpaperManager?.dispose();
    trayManager?.destroy();
    if (taskbarModifiedInSession) {
      bridge?.restoreTaskbar();
      taskbarModifiedInSession = false;
    }
    bridge?.shutdown();
  });

  void app.whenReady().then(async () => {
    cachedRendererTarget = selectRendererTarget(
      app.isPackaged, app.commandLine.hasSwitch('liquid-dev'), findBuiltIndexHtml()
    );
    await acquireStudioLock(app.getPath('userData'));
    if (isQuitting) return;
    store = new ConfigStore();
    const initialCfg = store.getConfig();
    if (initialCfg.eco.performanceMode !== 'ultraLight') {
      lastActivePerformanceMode = initialCfg.eco.performanceMode;
    }

    ecoManager = new EcoManager(initialCfg.eco);
    wallpaperManager = new WallpaperManager();
    wallpaperManager.registerProtocol();
    weatherService = new WeatherService();
    bridge = new BridgeClient();

    ecoManager.on('changed', () => {
      broadcast('runtime:changed', ecoManager.getState());
      syncTelemetryCadence();
      syncAudioStreamState();
      syncDockEdgeWatcher();
    });

    trayManager = new TrayManager({
      onOpenControlCenter: () => {
        openControlCenter();
      },
      onToggleStudio: () => {
        handleToggleStudio();
      },
      onApplyScene: (scene: BuiltinSceneId) => {
        handleApplyScene(scene);
      },
      onSetPerformanceMode: (mode: PerformanceMode) => {
        const prevConfig = store.getConfig();
        const updated = store.updateConfig({
          eco: {
            ...prevConfig.eco,
            performanceMode: mode,
          },
        });
        handleApplyConfigSideEffects(prevConfig, updated);
        const label =
          mode === 'epic'
            ? 'Chế độ Hoành tráng'
            : mode === 'balanced'
              ? 'Chế độ Cân bằng'
              : 'Siêu nhẹ (Eco)';
        emitToast('eco', label);
      },
      onToggleDock: () => {
        const prevConfig = store.getConfig();
        const updated = store.updateConfig({
          dock: {
            ...prevConfig.dock,
            enabled: !prevConfig.dock.enabled,
          },
        });
        handleApplyConfigSideEffects(prevConfig, updated);
      },
      onPeekTaskbar: () => {
        bridge.systemControl('peekTaskbar', 8000);
        emitToast(
          'taskbar',
          'Đã hiện tạm Taskbar Windows (8 giây)',
          'Tự động ẩn lại sau 8 giây'
        );
      },
      onRestoreTaskbar: () => {
        handleRestoreTaskbar();
      },
      onToggleLock: () => {
        const prevConfig = store.getConfig();
        const updated = store.updateConfig({ layoutLocked: !prevConfig.layoutLocked });
        handleApplyConfigSideEffects(prevConfig, updated);
      },
      onSetThemeMode: (mode: ThemeMode) => {
        const prevConfig = store.getConfig();
        const updated = store.updateConfig({ themeMode: mode });
        handleApplyConfigSideEffects(prevConfig, updated);
      },
      onSetIslandMode: (mode: IslandMode) => {
        const prevConfig = store.getConfig();
        const updated = store.updateConfig({ islandMode: mode });
        handleApplyConfigSideEffects(prevConfig, updated);
      },
      onSwitchMonitor: (displayId: number) => {
        switchMonitor(displayId);
      },
      onToggleAutostart: () => {
        const prevConfig = store.getConfig();
        const updated = store.updateConfig({ autostart: !prevConfig.autostart });
        handleApplyConfigSideEffects(prevConfig, updated);
      },
      onResetLayout: (preset?: LayoutPreset) => {
        const active = getActiveDisplayInfo();
        const updated = store.resetLayout(
          String(active.id),
          getEffectiveWorkArea(active, store.getConfig()),
          preset ?? 'showcase'
        );
        broadcast('config:changed', updated);
      },
    });

    const rawActiveDisplay = getActiveDisplayInfo();
    if (store.getConfig().activeDisplayId === null) {
      store.updateConfig({ activeDisplayId: rawActiveDisplay.id });
    }
    store.ensureDisplayLayout(
      String(rawActiveDisplay.id),
      getEffectiveWorkArea(rawActiveDisplay, store.getConfig())
    );
    const { displays: initialDisplays, activeDisplay: initialActiveDisplay } =
      getEffectiveDisplaysPayload(store.getConfig());

    await wallpaperManager.init();
    wallpaperManager.on('changed', (info) => {
      broadcast('wallpaper:changed', info);
    });

    bridge.on('ready', () => {
      const cfg = store.getConfig();
      const currentActive = getActiveDisplayInfo();
      if (desktopHwnd && cfg.eco.studioEnabled) {
        bridge.pinDesktop(desktopHwnd);
      }
      if (islandHwnd && cfg.eco.studioEnabled) {
        bridge.stripChrome(islandHwnd, true);
      }
      if (cfg.eco.studioEnabled) {
        positionWindowsForDisplay(currentActive);
      } else if (dockHwnd && shouldDockWindowExist(cfg)) {
        applyDockWindowBounds(currentActive);
        syncWorkspaceZones(currentActive);
      } else {
        syncWorkspaceZones(currentActive);
      }
      syncTaskbarConfig(true);
      syncTelemetryCadence(true);
      syncDockTracking(true);
      bridge.requestSystemStatus();
      syncAudioStreamState(true);
      syncEdgeWatcher();
      syncDockEdgeWatcher();
    });

    bridge.on('workspaceVisibility', (payload: WorkspaceVisibilityEvent) => {
      const nextIslandObstructed = Boolean(payload?.islandObstructed);
      const nextDockObstructed = Boolean(payload?.dockObstructed);
      const nextDesktopOccluded = Boolean(payload?.desktopOccluded);
      const nextFullscreenActive = Boolean(payload?.fullscreenActive);

      if (islandObstructed !== nextIslandObstructed) {
        islandObstructed = nextIslandObstructed;
        if (!nextIslandObstructed) {
          islandPeeked = false;
          edgeHoverSince = null;
          peekLeaveSince = null;
        }
        broadcastIslandAutoHide();
        syncEdgeWatcher();
        syncAudioStreamState();
      }

      dockObstructed = nextDockObstructed;
      fullscreenActive = nextFullscreenActive;
      if (nextFullscreenActive) {
        dockPopoverOpen = false;
      }
      if (!nextDockObstructed && dockPeeked && !dockPopoverOpen) {
        dockPeeked = false;
        dockEdgeHoverSince = null;
        dockPeekLeaveSince = null;
        ecoManager.setDockPeeked(false);
      }

      ecoManager.updateWorkspaceVisibility({
        desktopOccluded: nextDesktopOccluded,
        fullscreenActive: nextFullscreenActive,
        dockObstructed: nextDockObstructed,
      });
      syncDockEdgeWatcher();
    });

    // Backward-compatible listener when native emits legacy islandObstruction
    bridge.on('islandObstruction', (payload: { obstructed?: boolean }) => {
      const nextObstructed = Boolean(payload?.obstructed);
      if (islandObstructed === nextObstructed) {
        return;
      }
      islandObstructed = nextObstructed;
      if (!nextObstructed) {
        islandPeeked = false;
        edgeHoverSince = null;
        peekLeaveSince = null;
      }
      broadcastIslandAutoHide();
      syncEdgeWatcher();
      syncAudioStreamState();
    });

    bridge.on('dockApps', (snapshot: DockAppsSnapshot) => {
      latestDockApps = {
        pinned: Array.isArray(snapshot?.pinned) ? snapshot.pinned : [],
        running: Array.isArray(snapshot?.running) ? snapshot.running : [],
      };
      broadcast('dock:apps-changed', latestDockApps);
    });

    bridge.on('systemStatus', (status: SystemStatusState) => {
      latestSystemStatus = status;
      broadcast('system:status', status);
    });

    bridge.on('media', (media: MediaState) => {
      latestMedia = media;
      broadcast('media:changed', media);
      syncAudioStreamState();
    });

    bridge.on('telemetry', (telemetry: TelemetryState) => {
      latestTelemetry = telemetry;
      ecoManager.updateFromTelemetry(telemetry);
      broadcast('telemetry:changed', telemetry);
    });

    bridge.on('audio', (audio: AudioSpectrumState) => {
      latestAudio = audio;
      broadcast('audio:spectrum', audio);
    });

    bridge.on('processes', (processes: ProcessInfo[]) => {
      broadcast('processes:changed', processes);
    });

    bridge.on('error', (err: { scope?: string; message?: string }) => {
      console.warn('[LiquidBridge]', err?.scope ?? 'unknown', err?.message ?? '');
    });

    registerIpcHandlers();
    registerGlobalShortcuts();
    ecoManager.start();
    trayManager.init(store.getConfig(), initialDisplays, initialActiveDisplay);

    createWindows(rawActiveDisplay, cachedRendererTarget);
    bridge.start();

    void refreshWeatherData(false);
    weatherTimer = setInterval(() => {
      void refreshWeatherData(false);
    }, WEATHER_REFRESH_INTERVAL_MS);
    weatherTimer.unref();

    screen.on('display-added', () => {
      refreshDisplaysAndLayouts();
    });
    screen.on('display-removed', () => {
      refreshDisplaysAndLayouts();
    });
    screen.on('display-metrics-changed', () => {
      refreshDisplaysAndLayouts();
    });
  }).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    const code = (error as NodeJS.ErrnoException | null)?.code;
    const anotherRuntime = code === 'EADDRINUSE' || code === 'EBUSY' || code === 'EACCES';
    dialog.showErrorBox('Liquid Desktop Studio', anotherRuntime
      ? 'Một phiên Liquid Desktop Studio đang giữ dữ liệu. Hãy đóng phiên đó trước khi mở lại.'
      : message);
    app.quit();
  });
}
