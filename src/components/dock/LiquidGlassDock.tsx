import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import {
  Battery,
  BatteryCharging,
  Cable,
  ChevronUp,
  ExternalLink,
  Pin,
  PinOff,
  Volume1,
  Volume2,
  VolumeX,
  Wifi,
  WifiOff,
  X,
  XCircle,
} from 'lucide-react';
import type {
  AppConfig,
  AudioSpectrumState,
  DockActionPayload,
  DockAppsSnapshot,
  DockConfig,
  DockPinnedItem,
  DockRunningWindow,
  ResolvedTheme,
  SystemControlAction,
  SystemStatusState,
  TelemetryState,
  TrayIconActionKind,
  TrayIconItem,
  WallpaperInfo,
  WorkspaceRuntimeState,
} from '../../lib/types';
import type { DockVisibilityState } from '../../lib/eco';
import type { BuiltinSceneId } from '../../lib/scenes';
import { LiquidGlassSurface } from '../glass/LiquidGlassSurface';
import { SquircleAppIcon, resolveCuratedAppKey } from './SquircleAppIcon';
import { SystemTrayPopover } from './SystemTrayPopover';
import { TrayOverflowPopover } from './TrayOverflowPopover';
import { WindowSwitcherPopover } from './WindowSwitcherPopover';

const FALLBACK_SYSTEM_STATUS: SystemStatusState = {
  wifiEnabled: true,
  wifiConnected: true,
  wifiSsid: 'Wi-Fi',
  wifiSignal: 88,
  ethernetConnected: false,
  bluetoothSupported: true,
  bluetoothEnabled: true,
  bluetoothConnectedCount: 0,
  bluetoothDeviceName: null,
  audioDeviceName: 'System Audio',
  brightness: 80,
  brightnessSupported: false,
};

export interface LiquidGlassDockProps {
  config: AppConfig;
  dockApps: DockAppsSnapshot;
  runtime: WorkspaceRuntimeState;
  theme: ResolvedTheme;
  wallpaperUrl?: string | null;
  blurredUrlBase?: string | null;
  wallpaperStyle?: WallpaperInfo['style'];
  dockPosition?: { x: number; y: number };
  monitorSize?: { width: number; height: number };
  visibilityState: DockVisibilityState;
  previewMode?: boolean;
  systemStatus?: SystemStatusState | null;
  trayIcons?: TrayIconItem[];
  audio?: Pick<AudioSpectrumState, 'volume' | 'muted'> | null;
  telemetry?: Pick<TelemetryState, 'batteryPercent' | 'batteryCharging' | 'batteryAcOnline'> | null;
  onDockAction: (
    action: 'activate' | 'focus' | 'launch' | 'close' | 'openStart',
    payload?: DockActionPayload,
  ) => void;
  onTrayIconAction?: (
    id: string,
    action: TrayIconActionKind,
    screenPos?: { x: number; y: number },
  ) => void;
  onRefreshTrayIcons?: () => void;
  onUpdateDockConfig: (patch: Partial<DockConfig>) => void;
  onApplyScene?: (scene: BuiltinSceneId) => void;
  onSetVolume?: (level?: number, mute?: boolean) => void;
  onSystemControl?: (action: SystemControlAction, value?: number) => void;
  onPopoverOpenChange?: (open: boolean) => void;
  onOverlayLayoutChange?: () => void;
  onHoverInteractive: (active: boolean) => void;
  onLocalPeekChange?: (peeked: boolean) => void;
}

interface ResolvedDockAppEntry {
  id: string;
  pinnedItemId?: string;
  name: string;
  targetPath: string;
  args?: string;
  iconKey?: string;
  iconDataUrl?: string | null;
  processName?: string;
  isPinned: boolean;
  runningWindows: DockRunningWindow[];
  primaryWindow: DockRunningWindow | null;
  isRunning: boolean;
  isActive: boolean;
}

const dockTimeFormat = new Intl.DateTimeFormat('vi-VN', {
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
const dockDateFormat = new Intl.DateTimeFormat('vi-VN', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
});

const DockClock = React.memo(function DockClock() {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    let timer: number;
    const tick = () => {
      const current = new Date();
      setNow(current);
      timer = window.setTimeout(tick, 60_000 - (current.getTime() % 60_000));
    };
    const refresh = () => {
      window.clearTimeout(timer);
      tick();
    };
    tick();
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, []);

  return (
    <time className="liquid-dock-clock" dateTime={now.toISOString()}>
      <span>{dockTimeFormat.format(now)}</span>
      <span>{dockDateFormat.format(now)}</span>
    </time>
  );
});

interface TooltipState {
  id: string;
  label: string;
  subtitle?: string;
  centerX: number;
}

interface ContextMenuState {
  entry: ResolvedDockAppEntry;
  centerX: number;
}

interface WindowSwitcherState {
  entryId: string;
  anchorX: number;
}

interface PendingDragSession {
  pointerId: number;
  entryId: string;
  sourceZone: 'pinned' | 'running';
  startClientX: number;
  startClientY: number;
}

interface ActiveDragSession {
  pointerId: number;
  entryId: string;
  sourceZone: 'pinned' | 'running';
  targetZone: 'pinned' | 'running';
  targetIndex: number;
  scaleX: number;
  grabOffset: number;
  stepScreenPx: number;
  dividerCenterX: number;
  pinnedCenters: number[];
  runningCenters: number[];
  initialPinned: ResolvedDockAppEntry[];
  initialRunning: ResolvedDockAppEntry[];
  previewPinned: ResolvedDockAppEntry[];
  previewRunning: ResolvedDockAppEntry[];
  offsetX: number;
}

interface DragRenderState {
  entryId: string;
  targetZone: 'pinned' | 'running';
  previewPinned: ResolvedDockAppEntry[];
  previewRunning: ResolvedDockAppEntry[];
  offsetX: number;
}

const DRAG_ACTIVATION_PX = 5;
const MAX_EXTRA_RUNNING = 32;
const GENERIC_EXE_STEMS = new Set(['app', 'main', 'launcher', 'setup', 'update']);

function playDockIconClick(button: HTMLButtonElement): void {
  const icon = button.querySelector<HTMLElement>('.liquid-squircle');
  if (!icon || typeof icon.animate !== 'function') return;

  const id = 'dock-icon-click';
  icon.getAnimations().find((animation) => animation.id === id)?.cancel();

  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
    icon.animate([{ opacity: 0.68 }, { opacity: 1 }], {
      id,
      duration: 125,
      easing: 'steps(1, end)',
    });
    return;
  }

  // Keep the pop on the artwork so the button can still magnify independently.
  icon.animate(
    [
      { translate: '0 0', scale: '1', easing: 'ease-out' },
      { translate: '0 -10px', scale: '1.12', offset: 0.37, easing: 'ease-in-out' },
      { translate: '0 0', scale: '1' },
    ],
    { id, duration: 220 },
  );
}

function normalizePath(value?: string): string {
  return (value ?? '').trim().toLowerCase().replace(/\//g, '\\');
}

function getStem(value?: string): string {
  const norm = normalizePath(value);
  if (!norm) return '';
  const parts = norm.split('\\');
  const last = parts[parts.length - 1] ?? norm;
  return last.replace(/\.(exe|lnk|appref-ms|bat|cmd)$/i, '');
}

function normalizeNotificationApp(value: string): string {
  return value.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
}

function getPinnedSignature(pinned: DockPinnedItem): {
  curated: string | null;
  path: string;
  stem: string;
  name: string;
  isExePath: boolean;
} {
  const curated = resolveCuratedAppKey({
    name: pinned.name,
    targetPath: pinned.targetPath,
    iconKey: pinned.iconKey,
  });
  const path = normalizePath(pinned.targetPath);
  const stem = getStem(pinned.targetPath);
  const name = pinned.name.trim().toLowerCase();
  const isExePath = path.endsWith('.exe');
  return { curated, path, stem, name, isExePath };
}

/**
 * Computes running-window match identity strictly from `processName` and `exePath`.
 * NEVER passes `win.title` so arbitrary documents/tabs containing words like "chrome" or
 * "antigravity" are never falsely swallowed into a pinned app slot.
 */
function getRunningWindowSignature(win: DockRunningWindow): {
  curated: string | null;
  path: string;
  stem: string;
  procStem: string;
  exeStem: string;
} {
  const curated = resolveCuratedAppKey({
    processName: win.processName,
    targetPath: win.exePath,
  });
  const path = normalizePath(win.exePath);
  const procStem = getStem(win.processName);
  const exeStem = getStem(win.exePath);
  const stem = procStem || exeStem;
  return { curated, path, stem, procStem, exeStem };
}

function matchesRunningWindowPass2(pinned: DockPinnedItem, win: DockRunningWindow): boolean {
  const pSig = getPinnedSignature(pinned);
  const wSig = getRunningWindowSignature(win);

  if (pSig.path && wSig.path && pSig.path === wSig.path) {
    return true;
  }

  if (
    pSig.stem &&
    pSig.stem !== 'update' &&
    ((wSig.procStem && pSig.stem === wSig.procStem) ||
      (wSig.exeStem && pSig.stem === wSig.exeStem))
  ) {
    return true;
  }

  if (pSig.curated && wSig.curated && pSig.curated === wSig.curated) {
    if (pSig.curated === 'terminal') {
      const pIsPs = pSig.stem === 'powershell' || pSig.stem === 'pwsh';
      const wIsPs =
        wSig.procStem === 'powershell' ||
        wSig.procStem === 'pwsh' ||
        wSig.exeStem === 'powershell' ||
        wSig.exeStem === 'pwsh';
      if (pIsPs !== wIsPs && pSig.stem && wSig.stem) {
        return false;
      }
      return true;
    }

    const isLauncherStub =
      !pSig.isExePath ||
      pSig.stem === 'update' ||
      pSig.stem === 'wt' ||
      pSig.stem === 'windowsterminal';
    if (!isLauncherStub && pSig.stem && wSig.stem && pSig.stem !== wSig.stem) {
      return false;
    }
    return true;
  }

  if (pSig.name && wSig.stem && pSig.name === wSig.stem) {
    return true;
  }

  return false;
}

function getRunningGroupKey(win: DockRunningWindow): string {
  const wSig = getRunningWindowSignature(win);
  const rawStem = wSig.procStem || wSig.exeStem;
  const normStem = rawStem === 'wt' ? 'windowsterminal' : rawStem;

  if (wSig.curated && wSig.curated !== 'terminal') {
    return wSig.curated;
  }
  if (normStem && !GENERIC_EXE_STEMS.has(normStem)) {
    return normStem;
  }
  return wSig.path || normStem || win.hwnd;
}

function pickPrimaryWindow(windows: DockRunningWindow[]): DockRunningWindow | null {
  if (windows.length === 0) return null;
  const active = windows.find((w) => w.isActive);
  if (active) return active;
  const nonMinimized = windows.find((w) => !w.isMinimized);
  return nonMinimized ?? windows[0];
}

function formatRunningAppName(win: DockRunningWindow): string {
  const pathLower = normalizePath(win.exePath);
  const stem = getStem(win.processName) || getStem(win.exePath);
  if (stem === 'windowsterminal' || stem === 'wt') return 'Windows Terminal';
  if (stem === 'powershell' || stem === 'pwsh') return 'PowerShell';
  if (stem === 'cmd') return 'Command Prompt';
  if (stem === 'code') return 'VS Code';
  if (stem === 'code - insiders') return 'VS Code Insiders';
  if (stem === 'msedge') return 'Microsoft Edge';
  if (stem === 'chrome') return 'Google Chrome';
  if (stem === 'explorer') return 'File Explorer';
  if (
    stem === 'antigravity ide' ||
    stem === 'antigravity-ide' ||
    pathLower.includes('\\antigravity ide\\')
  ) {
    return 'Antigravity IDE';
  }
  if (stem === 'antigravity') return 'Antigravity';
  if (stem === 'taskmgr') return 'Task Manager';
  if (stem === 'systemsettings') return 'Settings';
  if (stem === 'notepad') return 'Notepad';
  if (stem === 'figma') return 'Figma';
  if (stem === 'obsidian') return 'Obsidian';
  if (stem === 'zalo') return 'Zalo';
  if (stem === 'telegram') return 'Telegram';
  if (stem) {
    return stem.charAt(0).toUpperCase() + stem.slice(1);
  }
  return win.title || 'App';
}

function mergeDockApps(
  configPinned: DockPinnedItem[],
  snapshotPinned: DockPinnedItem[],
  running: DockRunningWindow[],
  showRunningApps: boolean,
  groupWindows: boolean,
): {
  effectivePinned: DockPinnedItem[];
  pinnedEntries: ResolvedDockAppEntry[];
  extraRunningEntries: ResolvedDockAppEntry[];
} {
  const effectivePinned = configPinned.length > 0 ? configPinned : snapshotPinned;
  const matchedByPinnedIndex = new Map<number, DockRunningWindow[]>();
  const matchedWindowHwnds = new Set<string>();

  // Pass 1: Exact normalized executable path match so sibling installs (e.g. Antigravity vs Antigravity IDE) stay distinct
  for (const win of running) {
    if (matchedWindowHwnds.has(win.hwnd)) continue;
    const wPath = normalizePath(win.exePath);
    if (!wPath) continue;
    const exactIdx = effectivePinned.findIndex(
      (item) => normalizePath(item.targetPath) === wPath,
    );
    if (exactIdx !== -1) {
      const list = matchedByPinnedIndex.get(exactIdx) ?? [];
      list.push(win);
      matchedByPinnedIndex.set(exactIdx, list);
      matchedWindowHwnds.add(win.hwnd);
    }
  }

  // Pass 2: Stem & curated brand match for remaining windows (e.g. Discord Update.exe -> Discord.exe, wt.exe -> WindowsTerminal.exe)
  effectivePinned.forEach((item, idx) => {
    for (const win of running) {
      if (matchedWindowHwnds.has(win.hwnd)) continue;
      if (matchesRunningWindowPass2(item, win)) {
        const list = matchedByPinnedIndex.get(idx) ?? [];
        list.push(win);
        matchedByPinnedIndex.set(idx, list);
        matchedWindowHwnds.add(win.hwnd);
      }
    }
  });

  const pinnedEntries: ResolvedDockAppEntry[] = [];
  effectivePinned.forEach((item, idx) => {
    const matched = matchedByPinnedIndex.get(idx) ?? [];
    const primaryWindow = pickPrimaryWindow(matched);

    let iconDataUrl = item.iconDataUrl ?? null;
    if (!iconDataUrl) {
      const snapMatch = snapshotPinned.find(
        (sp) =>
          sp.id === item.id ||
          (normalizePath(sp.targetPath) &&
            normalizePath(sp.targetPath) === normalizePath(item.targetPath)),
      );
      iconDataUrl = snapMatch?.iconDataUrl ?? primaryWindow?.iconDataUrl ?? null;
    }

    if (!groupWindows && matched.length >= 2) {
      const firstWin = matched[0];
      pinnedEntries.push({
        id: item.id,
        pinnedItemId: item.id,
        name: item.name,
        targetPath: item.targetPath,
        args: item.args,
        iconKey: item.iconKey,
        iconDataUrl: firstWin.iconDataUrl ?? iconDataUrl,
        processName: firstWin.processName,
        isPinned: true,
        runningWindows: [firstWin],
        primaryWindow: firstWin,
        isRunning: true,
        isActive: firstWin.isActive,
      });

      for (let i = 1; i < matched.length; i += 1) {
        const extraWin = matched[i];
        pinnedEntries.push({
          id: `win-${extraWin.hwnd}`,
          pinnedItemId: item.id,
          name: item.name,
          targetPath: item.targetPath,
          args: item.args,
          iconKey: item.iconKey,
          iconDataUrl: extraWin.iconDataUrl ?? iconDataUrl,
          processName: extraWin.processName,
          isPinned: true,
          runningWindows: [extraWin],
          primaryWindow: extraWin,
          isRunning: true,
          isActive: extraWin.isActive,
        });
      }
      return;
    }

    pinnedEntries.push({
      id: item.id,
      pinnedItemId: item.id,
      name: item.name,
      targetPath: item.targetPath,
      args: item.args,
      iconKey: item.iconKey,
      iconDataUrl,
      processName: primaryWindow?.processName,
      isPinned: true,
      runningWindows: matched,
      primaryWindow,
      isRunning: matched.length > 0,
      isActive: matched.some((w) => w.isActive),
    });
  });

  if (!showRunningApps) {
    return { effectivePinned, pinnedEntries, extraRunningEntries: [] };
  }

  if (!groupWindows) {
    const extraRunningEntries: ResolvedDockAppEntry[] = [];
    for (const win of running) {
      if (matchedWindowHwnds.has(win.hwnd)) continue;
      if (extraRunningEntries.length >= MAX_EXTRA_RUNNING) break;
      extraRunningEntries.push({
        id: `win-${win.hwnd}`,
        name: formatRunningAppName(win),
        targetPath: win.exePath || win.processName,
        iconKey:
          resolveCuratedAppKey({
            processName: win.processName,
            targetPath: win.exePath,
          }) ?? undefined,
        iconDataUrl: win.iconDataUrl ?? null,
        processName: win.processName,
        isPinned: false,
        runningWindows: [win],
        primaryWindow: win,
        isRunning: true,
        isActive: win.isActive,
      });
    }
    return { effectivePinned, pinnedEntries, extraRunningEntries };
  }

  const extraGroups = new Map<string, DockRunningWindow[]>();
  for (const win of running) {
    if (matchedWindowHwnds.has(win.hwnd)) continue;
    const groupKey = getRunningGroupKey(win);
    const list = extraGroups.get(groupKey);
    if (list) {
      list.push(win);
    } else {
      extraGroups.set(groupKey, [win]);
    }
  }

  const extraRunningEntries: ResolvedDockAppEntry[] = [];
  for (const [groupKey, windows] of extraGroups.entries()) {
    if (extraRunningEntries.length >= MAX_EXTRA_RUNNING) break;
    const primary = pickPrimaryWindow(windows);
    if (!primary) continue;
    extraRunningEntries.push({
      id: `run-${groupKey}`,
      name: formatRunningAppName(primary),
      targetPath: primary.exePath || primary.processName,
      iconKey:
        resolveCuratedAppKey({
          processName: primary.processName,
          targetPath: primary.exePath,
        }) ?? undefined,
      iconDataUrl: primary.iconDataUrl ?? null,
      processName: primary.processName,
      isPinned: false,
      runningWindows: windows,
      primaryWindow: primary,
      isRunning: true,
      isActive: windows.some((w) => w.isActive),
    });
  }

  return { effectivePinned, pinnedEntries, extraRunningEntries };
}

function findClosestCenterIndex(centers: number[], x: number): number {
  if (centers.length <= 1) return 0;
  let bestIdx = 0;
  let bestDist = Infinity;
  for (let i = 0; i < centers.length; i += 1) {
    const dist = Math.abs(centers[i] - x);
    if (dist < bestDist) {
      bestDist = dist;
      bestIdx = i;
    }
  }
  return bestIdx;
}

function evaluateDragSession(
  session: ActiveDragSession,
  clientX: number,
): Pick<
  ActiveDragSession,
  'targetZone' | 'targetIndex' | 'previewPinned' | 'previewRunning' | 'offsetX'
> {
  const draggedCenterX = clientX - session.grabOffset;

  if (session.sourceZone === 'pinned') {
    const targetIndex = findClosestCenterIndex(session.pinnedCenters, draggedCenterX);
    const dragged = session.initialPinned.find((e) => e.id === session.entryId);
    if (!dragged) {
      return {
        targetZone: 'pinned',
        targetIndex: 0,
        previewPinned: session.initialPinned,
        previewRunning: session.initialRunning,
        offsetX: 0,
      };
    }
    const without = session.initialPinned.filter((e) => e.id !== session.entryId);
    const previewPinned = [
      ...without.slice(0, targetIndex),
      dragged,
      ...without.slice(targetIndex),
    ];
    const slotCenter = session.pinnedCenters[targetIndex] ?? draggedCenterX;
    return {
      targetZone: 'pinned',
      targetIndex,
      previewPinned,
      previewRunning: session.initialRunning,
      offsetX: (draggedCenterX - slotCenter) / session.scaleX,
    };
  }

  const dragged = session.initialRunning.find((e) => e.id === session.entryId);
  if (!dragged) {
    return {
      targetZone: 'running',
      targetIndex: 0,
      previewPinned: session.initialPinned,
      previewRunning: session.initialRunning,
      offsetX: 0,
    };
  }

  const crossesIntoPinned =
    session.initialPinned.length > 0 && draggedCenterX < session.dividerCenterX;

  if (crossesIntoPinned) {
    let targetIndex = 0;
    while (
      targetIndex < session.pinnedCenters.length &&
      session.pinnedCenters[targetIndex] < draggedCenterX
    ) {
      targetIndex += 1;
    }
    const previewPinned = [
      ...session.initialPinned.slice(0, targetIndex),
      dragged,
      ...session.initialPinned.slice(targetIndex),
    ];
    const previewRunning = session.initialRunning.filter((e) => e.id !== session.entryId);
    const dividerShift = previewRunning.length === 0 ? 8 * session.scaleX : 0;
    const baseLeft = session.pinnedCenters[0] ?? draggedCenterX;
    const slotCenter = baseLeft + dividerShift + targetIndex * session.stepScreenPx;
    return {
      targetZone: 'pinned',
      targetIndex,
      previewPinned,
      previewRunning,
      offsetX: (draggedCenterX - slotCenter) / session.scaleX,
    };
  }

  const targetIndex = findClosestCenterIndex(session.runningCenters, draggedCenterX);
  const without = session.initialRunning.filter((e) => e.id !== session.entryId);
  const previewRunning = [
    ...without.slice(0, targetIndex),
    dragged,
    ...without.slice(targetIndex),
  ];
  const slotCenter = session.runningCenters[targetIndex] ?? draggedCenterX;
  return {
    targetZone: 'running',
    targetIndex,
    previewPinned: session.initialPinned,
    previewRunning,
    offsetX: (draggedCenterX - slotCenter) / session.scaleX,
  };
}

/**
 * Floating Apple iOS 26 / macOS Tahoe Liquid Glass Hybrid Dock with GPU-only cosine magnification,
 * Dual-Mode Squircle / Crystal Mono icons, Drag-and-Drop App Reordering, Eco toggle, and Smart Auto-Hide.
 */
export const LiquidGlassDock = React.memo(function LiquidGlassDock({
  config,
  dockApps,
  runtime,
  theme,
  wallpaperUrl = null,
  blurredUrlBase = null,
  wallpaperStyle = 'fill',
  dockPosition = { x: 400, y: 980 },
  monitorSize = { width: 1920, height: 1080 },
  visibilityState,
  previewMode = false,
  systemStatus = null,
  trayIcons = [],
  audio = null,
  telemetry = null,
  onDockAction,
  onTrayIconAction,
  onRefreshTrayIcons,
  onUpdateDockConfig,
  onSetVolume,
  onSystemControl,
  onPopoverOpenChange,
  onOverlayLayoutChange,
  onHoverInteractive,
  onLocalPeekChange,
}: LiquidGlassDockProps) {
  const isLight = theme === 'light';
  const isEcoActive = runtime.effectivePerformanceMode === 'ultraLight';
  const reduceMotion = useReducedMotion();
  const isHidden = visibilityState === 'hidden';

  const containerRef = useRef<HTMLDivElement | null>(null);
  const utilitiesRef = useRef<HTMLDivElement | null>(null);
  const appsStripRef = useRef<HTMLDivElement | null>(null);
  const appsDividerRef = useRef<HTMLSpanElement | null>(null);
  const slotRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const slotCenterCacheRef = useRef<Map<string, number>>(new Map());
  const magTargetRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const contextMenuElRef = useRef<HTMLDivElement | null>(null);
  const magnifiedTargets = useRef(new Set<HTMLButtonElement>());
  const rafRef = useRef<number | null>(null);
  const pointerClientXRef = useRef<number | null>(null);

  const dockHoveredRef = useRef(false);
  const switcherHoveredRef = useRef(false);
  const contextOpenRef = useRef(false);
  const popoverOpenRef = useRef(false);
  const trayOverflowOpenRef = useRef(false);
  const windowSwitcherOpenRef = useRef(false);
  const dragActiveRef = useRef(false);
  const pendingDragRef = useRef<PendingDragSession | null>(null);
  const activeDragRef = useRef<ActiveDragSession | null>(null);
  const cleanupDragListenersRef = useRef<(() => void) | null>(null);
  const suppressNextClickRef = useRef(false);
  const lastInteractiveRef = useRef<boolean | null>(null);
  const switcherOpenTimerRef = useRef<number | null>(null);
  const switcherCloseTimerRef = useRef<number | null>(null);
  const lastCycledHwndRef = useRef<{ entryId: string; hwnd: string } | null>(null);

  const [hoveredItemId, setHoveredItemId] = useState<string | null>(null);
  const [tooltip, setTooltip] = useState<TooltipState | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [contextMenuHalfWidth, setContextMenuHalfWidth] = useState<number>(260);
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [trayOverflowOpen, setTrayOverflowOpen] = useState(false);
  const [windowSwitcher, setWindowSwitcher] = useState<WindowSwitcherState | null>(null);
  const [runningOrder, setRunningOrder] = useState<string[]>([]);
  const [pinnedSlotOrder, setPinnedSlotOrder] = useState<string[]>([]);
  const [dragState, setDragState] = useState<DragRenderState | null>(null);
  const [layoutWidths, setLayoutWidths] = useState({ viewport: 0, utilities: 0 });
  const [acknowledgedAttention, setAcknowledgedAttention] = useState(() => new Set<number>());
  const [acknowledgedNotifications, setAcknowledgedNotifications] = useState(() => new Set<number>());

  useEffect(() => {
    setAcknowledgedAttention((previous) => {
      if (previous.size === 0) return previous;
      const pending = new Set<number>();
      for (const { attentionToken } of dockApps.running) {
        if (attentionToken !== undefined && previous.has(attentionToken)) pending.add(attentionToken);
      }
      return pending.size === previous.size ? previous : pending;
    });
  }, [dockApps.running]);

  useEffect(() => {
    setAcknowledgedNotifications((previous) => {
      if (previous.size === 0) return previous;
      const remaining = dockApps.notifications?.filter(({ id }) => previous.has(id)) ?? [];
      return remaining.length === previous.size ? previous : new Set(remaining.map(({ id }) => id));
    });
  }, [dockApps.notifications]);

  const effectiveSystemStatus = systemStatus ?? FALLBACK_SYSTEM_STATUS;
  const volumeLevel = Math.min(1, Math.max(0, audio?.volume ?? 0.68));
  const isMuted = Boolean(audio?.muted);
  const volumePct = isMuted ? 0 : Math.round(volumeLevel * 100);
  const batteryPct =
    telemetry && telemetry.batteryPercent >= 0
      ? Math.round(Math.min(100, telemetry.batteryPercent))
      : null;
  const isBatteryCharging = Boolean(telemetry?.batteryCharging);
  const networkStatus = effectiveSystemStatus.wifiEnabled && effectiveSystemStatus.wifiConnected
    ? 'wifi'
    : effectiveSystemStatus.ethernetConnected ? 'ethernet' : 'offline';
  const groupWindows = config.dock.groupWindows !== false;

  const { effectivePinned, pinnedEntries: rawPinnedEntries, extraRunningEntries: rawExtraRunningEntries } = useMemo(
    () =>
      mergeDockApps(
        config.dock.pinnedItems,
        dockApps.pinned,
        dockApps.running,
        config.dock.showRunningApps,
        groupWindows,
      ),
    [
      config.dock.pinnedItems,
      config.dock.showRunningApps,
      dockApps.pinned,
      dockApps.running,
      groupWindows,
    ],
  );

  const pinnedEntries = useMemo(() => {
    if (groupWindows || pinnedSlotOrder.length === 0) {
      return rawPinnedEntries;
    }
    const orderIdx = new Map(pinnedSlotOrder.map((id, idx) => [id, idx]));
    return [...rawPinnedEntries].sort((a, b) => {
      if (a.pinnedItemId !== b.pinnedItemId) return 0;
      const ai = orderIdx.get(a.id);
      const bi = orderIdx.get(b.id);
      if (ai === undefined && bi === undefined) return 0;
      if (ai === undefined) return 1;
      if (bi === undefined) return -1;
      return ai - bi;
    });
  }, [groupWindows, pinnedSlotOrder, rawPinnedEntries]);

  const extraRunningEntries = useMemo(() => {
    if (rawExtraRunningEntries.length <= 1) {
      return rawExtraRunningEntries;
    }
    const byId = new Map(rawExtraRunningEntries.map((entry) => [entry.id, entry]));
    const ordered: ResolvedDockAppEntry[] = [];
    for (const id of runningOrder) {
      const found = byId.get(id);
      if (found) {
        ordered.push(found);
        byId.delete(id);
      }
    }
    for (const remaining of byId.values()) {
      ordered.push(remaining);
    }
    return ordered;
  }, [rawExtraRunningEntries, runningOrder]);

  useEffect(() => {
    const nextIds = extraRunningEntries.map((entry) => entry.id);
    setRunningOrder((prev) => {
      if (prev.length === nextIds.length && prev.every((id, idx) => id === nextIds[idx])) {
        return prev;
      }
      return nextIds;
    });
  }, [extraRunningEntries]);

  const displayPinnedEntries = dragState ? dragState.previewPinned : pinnedEntries;
  const displayRunningEntries = dragState ? dragState.previewRunning : extraRunningEntries;

  const allAppEntries = useMemo(
    () => [...pinnedEntries, ...extraRunningEntries],
    [pinnedEntries, extraRunningEntries],
  );

  const notificationsByEntry = useMemo(() => {
    const pending = new Map<string, number[]>();
    if (!dockApps.notifications?.length) return pending;

    const entryByName = new Map<string, string>();
    for (const entry of allAppEntries) {
      for (const value of [entry.name, getStem(entry.processName), getStem(entry.targetPath)]) {
        const name = normalizeNotificationApp(value);
        if (name && !GENERIC_EXE_STEMS.has(name) && !entryByName.has(name)) {
          entryByName.set(name, entry.id);
        }
      }
    }
    for (const { id, appId, appName } of dockApps.notifications) {
      if (acknowledgedNotifications.has(id)) continue;
      // Unpackaged apps commonly end their AUMID in the executable's name.
      const appIdTail = appId.split(/[.!\\/]/).pop() ?? '';
      const entry =
        entryByName.get(normalizeNotificationApp(appIdTail)) ??
        entryByName.get(normalizeNotificationApp(appName));
      if (!entry) continue;
      const ids = pending.get(entry) ?? [];
      ids.push(id);
      pending.set(entry, ids);
    }
    return pending;
  }, [acknowledgedNotifications, allAppEntries, dockApps.notifications]);

  useEffect(() => {
    lastCycledHwndRef.current = null;
  }, [dockApps.running]);

  const activeSwitcherEntry = useMemo(() => {
    if (!windowSwitcher) return null;
    const found = allAppEntries.find((e) => e.id === windowSwitcher.entryId);
    if (!found || found.runningWindows.length === 0) return null;
    return found;
  }, [allAppEntries, windowSwitcher]);

  const clearSwitcherOpenTimer = useCallback(() => {
    if (switcherOpenTimerRef.current !== null) {
      window.clearTimeout(switcherOpenTimerRef.current);
      switcherOpenTimerRef.current = null;
    }
  }, []);

  const clearSwitcherCloseTimer = useCallback(() => {
    if (switcherCloseTimerRef.current !== null) {
      window.clearTimeout(switcherCloseTimerRef.current);
      switcherCloseTimerRef.current = null;
    }
  }, []);

  const closeWindowSwitcherImmediate = useCallback(() => {
    clearSwitcherOpenTimer();
    clearSwitcherCloseTimer();
    switcherHoveredRef.current = false;
    setWindowSwitcher(null);
  }, [clearSwitcherCloseTimer, clearSwitcherOpenTimer]);

  const scheduleCloseWindowSwitcher = useCallback(
    (delayMs = 220) => {
      clearSwitcherCloseTimer();
      switcherCloseTimerRef.current = window.setTimeout(() => {
        switcherCloseTimerRef.current = null;
        if (!switcherHoveredRef.current) {
          setWindowSwitcher(null);
        }
      }, delayMs);
    },
    [clearSwitcherCloseTimer],
  );

  useEffect(() => {
    if (windowSwitcher && !activeSwitcherEntry) {
      switcherHoveredRef.current = false;
      setWindowSwitcher(null);
    }
  }, [activeSwitcherEntry, windowSwitcher]);

  useLayoutEffect(() => {
    const viewport = containerRef.current;
    const utilities = utilitiesRef.current;
    if (!viewport || !utilities) return;

    const measure = () => {
      slotCenterCacheRef.current.clear();
      const next = { viewport: viewport.clientWidth, utilities: utilities.offsetWidth };
      setLayoutWidths((prev) =>
        prev.viewport === next.viewport && prev.utilities === next.utilities ? prev : next,
      );
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    observer.observe(utilities);
    return () => observer.disconnect();
  }, [isHidden]);

  const totalAppSlots = displayPinnedEntries.length + displayRunningEntries.length;
  const hasAppsDivider = displayPinnedEntries.length > 0 && displayRunningEntries.length > 0;
  // Allow for the shell margins and padding, four row gaps and two separators.
  const appsAndStartWidth = (layoutWidths.viewport || monitorSize.width) - (layoutWidths.utilities || 190) - 66;
  const appRowWidth = (size: number) =>
    totalAppSlots * (size + 6) + Math.max(0, totalAppSlots - 1) * 5 + (hasAppsDivider ? 6 : 0);
  const fitsAppRow = (size: number) => appRowWidth(size) + size + 6 <= appsAndStartWidth;
  const densityCap = totalAppSlots >= 21 ? 28 : totalAppSlots >= 16 ? 32 : totalAppSlots >= 13 ? 36 : 40;
  const appIconSize = [40, 36, 32, 28].find((size) => size <= densityCap && fitsAppRow(size)) ?? 28;
  const needsAppsScroll = totalAppSlots > 0 && !fitsAppRow(appIconSize);
  const magnificationAllowed =
    visibilityState === 'visible' && config.dock.magnification && !isEcoActive && !reduceMotion;

  const slotWidth = appIconSize + 6;
  const slotHeight = appIconSize + 10;
  const buttonSize = appIconSize + 2;

  const syncInteractive = useCallback(
    (force?: boolean) => {
      const next =
        typeof force === 'boolean'
          ? force
          : visibilityState === 'visible' &&
            (dockHoveredRef.current ||
              switcherHoveredRef.current ||
              contextOpenRef.current ||
              popoverOpenRef.current ||
              trayOverflowOpenRef.current ||
              windowSwitcherOpenRef.current ||
              dragActiveRef.current);
      if (lastInteractiveRef.current !== next) {
        lastInteractiveRef.current = next;
        onHoverInteractive(next);
      }
    },
    [onHoverInteractive, visibilityState],
  );

  const hasWindowSwitcher = Boolean(activeSwitcherEntry);
  const hasContextMenu = Boolean(contextMenu);
  const isDragging = Boolean(dragState);

  useLayoutEffect(() => {
    slotCenterCacheRef.current.clear();
  }, [totalAppSlots, appIconSize, hasAppsDivider, isDragging, layoutWidths]);

  useLayoutEffect(() => {
    if (!contextMenu) {
      setContextMenuHalfWidth(260);
      return;
    }
    const el = contextMenuElRef.current;
    if (el) {
      const w = el.offsetWidth || el.getBoundingClientRect().width;
      if (w > 0) {
        setContextMenuHalfWidth(Math.max(260, Math.ceil(w / 2) + 8));
      }
    }
  }, [contextMenu]);

  useLayoutEffect(() => {
    onOverlayLayoutChange?.();
  }, [
    onOverlayLayoutChange,
    popoverOpen,
    trayOverflowOpen,
    hasContextMenu,
    contextMenu?.entry.id,
    windowSwitcher?.entryId,
    activeSwitcherEntry?.runningWindows.length,
    visibilityState,
  ]);
  useEffect(() => {
    contextOpenRef.current = hasContextMenu;
    popoverOpenRef.current = popoverOpen;
    trayOverflowOpenRef.current = trayOverflowOpen;
    windowSwitcherOpenRef.current = hasWindowSwitcher;
    dragActiveRef.current = isDragging;
    onPopoverOpenChange?.(
      popoverOpen || trayOverflowOpen || hasContextMenu || hasWindowSwitcher || isDragging,
    );
    syncInteractive();
  }, [
    hasContextMenu,
    hasWindowSwitcher,
    isDragging,
    onPopoverOpenChange,
    popoverOpen,
    syncInteractive,
    trayOverflowOpen,
  ]);

  useEffect(() => {
    if (visibilityState !== 'visible') {
      cleanupDragListenersRef.current?.();
      dockHoveredRef.current = false;
      switcherHoveredRef.current = false;
      pendingDragRef.current = null;
      activeDragRef.current = null;
      dragActiveRef.current = false;
      clearSwitcherOpenTimer();
      clearSwitcherCloseTimer();
      setHoveredItemId(null);
      setTooltip(null);
      setContextMenu(null);
      setPopoverOpen(false);
      setTrayOverflowOpen(false);
      setWindowSwitcher(null);
      setDragState(null);
      syncInteractive(false);
    } else {
      syncInteractive();
    }
  }, [clearSwitcherCloseTimer, clearSwitcherOpenTimer, syncInteractive, visibilityState]);

  useEffect(() => {
    return () => {
      cleanupDragListenersRef.current?.();
      clearSwitcherOpenTimer();
      clearSwitcherCloseTimer();
      pendingDragRef.current = null;
      activeDragRef.current = null;
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
      }
      if (
        popoverOpenRef.current ||
        trayOverflowOpenRef.current ||
        contextOpenRef.current ||
        windowSwitcherOpenRef.current ||
        dragActiveRef.current
      ) {
        onPopoverOpenChange?.(false);
      }
      onHoverInteractive(false);
    };
  }, [clearSwitcherCloseTimer, clearSwitcherOpenTimer, onHoverInteractive, onPopoverOpenChange]);

  // Close TrayOverflowPopover on Escape or outside pointerdown
  useEffect(() => {
    if (!trayOverflowOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setTrayOverflowOpen(false);
      }
    };
    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.closest('[data-dock-tray-overflow-popover="true"]') ||
          target.closest('[data-dock-tray-overflow-btn="true"]'))
      ) {
        return;
      }
      setTrayOverflowOpen(false);
    };
    window.addEventListener('keydown', handleKey);
    window.addEventListener('pointerdown', handlePointerDown);
    return () => {
      window.removeEventListener('keydown', handleKey);
      window.removeEventListener('pointerdown', handlePointerDown);
    };
  }, [trayOverflowOpen]);

  // Close SystemTrayPopover on Escape or outside pointerdown (works cleanly across CSS scale transforms)
  useEffect(() => {
    if (!popoverOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setPopoverOpen(false);
      }
    };
    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.closest('[data-dock-tray-popover="true"]') ||
          target.closest('[data-dock-status-pill="true"]'))
      ) {
        return;
      }
      setPopoverOpen(false);
    };
    window.addEventListener('keydown', handleKey);
    window.addEventListener('pointerdown', handlePointerDown);
    return () => {
      window.removeEventListener('keydown', handleKey);
      window.removeEventListener('pointerdown', handlePointerDown);
    };
  }, [popoverOpen]);

  // Close context menu on Escape or outside pointerdown
  useEffect(() => {
    if (!contextMenu) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setContextMenu(null);
      }
    };
    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && target.closest('[data-dock-context-menu="true"]')) {
        return;
      }
      setContextMenu(null);
    };
    window.addEventListener('keydown', handleKey);
    window.addEventListener('pointerdown', handlePointerDown);
    return () => {
      window.removeEventListener('keydown', handleKey);
      window.removeEventListener('pointerdown', handlePointerDown);
    };
  }, [contextMenu]);

  // Close WindowSwitcherPopover on Escape or outside pointerdown
  useEffect(() => {
    if (!windowSwitcher) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        closeWindowSwitcherImmediate();
      }
    };
    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.closest('[data-dock-window-switcher="true"]') ||
          target.closest(`[data-dock-slot-id="${windowSwitcher.entryId}"]`))
      ) {
        return;
      }
      closeWindowSwitcherImmediate();
    };
    window.addEventListener('keydown', handleKey);
    window.addEventListener('pointerdown', handlePointerDown);
    return () => {
      window.removeEventListener('keydown', handleKey);
      window.removeEventListener('pointerdown', handlePointerDown);
    };
  }, [closeWindowSwitcherImmediate, windowSwitcher]);

  const resetMagnification = useCallback(() => {
    pointerClientXRef.current = null;
    slotCenterCacheRef.current.clear();
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    magnifiedTargets.current.forEach((el) => {
      el.style.removeProperty('transform');
      el.style.removeProperty('z-index');
    });
    magnifiedTargets.current.clear();
  }, []);

  useEffect(() => {
    if (!magnificationAllowed) {
      resetMagnification();
    }
  }, [magnificationAllowed, resetMagnification]);

  const applyMagnificationFrame = useCallback(() => {
    rafRef.current = null;
    const px = pointerClientXRef.current;
    if (px === null || !magnificationAllowed) {
      return;
    }
    const radius = 92;
    const next = new Set<HTMLButtonElement>();
    const targets: { element: HTMLButtonElement; delta: number }[] = [];
    // Populate cached slot X-centers lazily on first frame so subsequent pointermoves perform zero layout reads.
    for (const [id, slotEl] of slotRefs.current) {
      const targetEl = magTargetRefs.current.get(id);
      if (!targetEl) continue;
      let centerX = slotCenterCacheRef.current.get(id);
      if (centerX === undefined) {
        const rect = slotEl.getBoundingClientRect();
        centerX = rect.left + rect.width / 2;
        slotCenterCacheRef.current.set(id, centerX);
      }
      const delta = centerX - px;
      if (Math.abs(delta) < radius) targets.push({ element: targetEl, delta });
    }

    for (const { element, delta } of targets) {
      const ease = Math.cos(Math.abs(delta) / radius * Math.PI / 2) ** 2;
      element.style.transform = `translateY(${(-7 * ease).toFixed(2)}px) scale(${(1 + 0.18 * ease).toFixed(3)})`;
      element.style.zIndex = String(10 + Math.round(ease * 20));
      next.add(element);
    }
    for (const element of magnifiedTargets.current) {
      if (next.has(element)) continue;
      element.style.removeProperty('transform');
      element.style.removeProperty('z-index');
    }
    magnifiedTargets.current = next;
  }, [magnificationAllowed]);

  const handleDockPointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!magnificationAllowed || activeDragRef.current) return;
      pointerClientXRef.current = e.clientX;
      if (rafRef.current === null) {
        rafRef.current = requestAnimationFrame(applyMagnificationFrame);
      }
    },
    [applyMagnificationFrame, magnificationAllowed],
  );

  const handleDockPointerEnter = useCallback(() => {
    dockHoveredRef.current = true;
    slotCenterCacheRef.current.clear();
    syncInteractive();
  }, [syncInteractive]);

  const handleDockPointerLeave = useCallback(() => {
    dockHoveredRef.current = false;
    setHoveredItemId(null);
    setTooltip(null);
    resetMagnification();
    syncInteractive();
  }, [resetMagnification, syncInteractive]);

  const computeAnchorX = useCallback((el: HTMLElement | null): number => {
    if (!el || !containerRef.current) return 200;
    const containerRect = containerRef.current.getBoundingClientRect();
    const itemRect = el.getBoundingClientRect();
    const scaleX =
      containerRef.current.offsetWidth > 0
        ? containerRect.width / containerRef.current.offsetWidth
        : 1;
    return (itemRect.left + itemRect.width * 0.5 - containerRect.left) / (scaleX || 1);
  }, []);

  const showItemTooltip = useCallback(
    (id: string, label: string, subtitle: string | undefined, el: HTMLElement | null) => {
      if (activeDragRef.current) return;
      setHoveredItemId(id);
      if (contextMenu || popoverOpen || trayOverflowOpen || windowSwitcher) return;
      const centerX = computeAnchorX(el);
      setTooltip({ id, label, subtitle, centerX });
    },
    [computeAnchorX, contextMenu, popoverOpen, trayOverflowOpen, windowSwitcher],
  );

  const clearItemTooltip = useCallback((id: string) => {
    setHoveredItemId((prev) => (prev === id ? null : prev));
    setTooltip((prev) => (prev && prev.id === id ? null : prev));
  }, []);

  const handleAppSlotPointerEnter = useCallback(
    (
      entry: ResolvedDockAppEntry,
      subtitle: string | undefined,
      el: HTMLElement | null,
    ) => {
      if (activeDragRef.current) return;
      setHoveredItemId(entry.id);
      clearSwitcherOpenTimer();

      if (entry.runningWindows.length > 0 && !contextMenu && !popoverOpen && !trayOverflowOpen) {
        if (windowSwitcher?.entryId === entry.id) {
          clearSwitcherCloseTimer();
          setTooltip(null);
          return;
        }
        const anchorX = computeAnchorX(el);
        if (!windowSwitcher) {
          setTooltip({ id: entry.id, label: entry.name, subtitle, centerX: anchorX });
        }
        switcherOpenTimerRef.current = window.setTimeout(() => {
          switcherOpenTimerRef.current = null;
          clearSwitcherCloseTimer();
          setTooltip(null);
          setWindowSwitcher({ entryId: entry.id, anchorX });
        }, 160);
        return;
      }

      if (!contextMenu && !popoverOpen && !trayOverflowOpen && !windowSwitcher) {
        const centerX = computeAnchorX(el);
        setTooltip({ id: entry.id, label: entry.name, subtitle, centerX });
      }
    },
    [
      clearSwitcherCloseTimer,
      clearSwitcherOpenTimer,
      computeAnchorX,
      contextMenu,
      popoverOpen,
      trayOverflowOpen,
      windowSwitcher,
    ],
  );

  const handleAppSlotPointerLeave = useCallback(
    (entry: ResolvedDockAppEntry) => {
      clearSwitcherOpenTimer();
      clearItemTooltip(entry.id);
      if (windowSwitcher?.entryId === entry.id) {
        scheduleCloseWindowSwitcher(220);
      }
    },
    [clearItemTooltip, clearSwitcherOpenTimer, scheduleCloseWindowSwitcher, windowSwitcher?.entryId],
  );

  const registerSlotRef = useCallback(
    (id: string) => (el: HTMLDivElement | null) => {
      if (el) {
        slotRefs.current.set(id, el);
      } else {
        slotRefs.current.delete(id);
      }
    },
    [],
  );

  const registerMagTargetRef = useCallback(
    (id: string) => (el: HTMLButtonElement | null) => {
      if (el) {
        magTargetRefs.current.set(id, el);
      } else {
        magTargetRefs.current.delete(id);
      }
    },
    [],
  );

  const latestDragContextRef = useRef({
    pinnedEntries,
    extraRunningEntries,
    effectivePinned,
    groupWindows,
    slotWidth,
    onUpdateDockConfig,
  });
  latestDragContextRef.current = {
    pinnedEntries,
    extraRunningEntries,
    effectivePinned,
    groupWindows,
    slotWidth,
    onUpdateDockConfig,
  };

  const handleAppPointerDown = useCallback(
    (e: React.PointerEvent<HTMLButtonElement>, entry: ResolvedDockAppEntry) => {
      if (e.button !== 0) return;
      suppressNextClickRef.current = false;
      cleanupDragListenersRef.current?.();

      const trackedPointerId = e.pointerId;
      pendingDragRef.current = {
        pointerId: trackedPointerId,
        entryId: entry.id,
        sourceZone: entry.isPinned ? 'pinned' : 'running',
        startClientX: e.clientX,
        startClientY: e.clientY,
      };

      const finishDrag = (commit: boolean) => {
        cleanupDragListenersRef.current?.();
        pendingDragRef.current = null;
        const session = activeDragRef.current;
        activeDragRef.current = null;
        dragActiveRef.current = false;
        if (!session) {
          return;
        }

        setDragState(null);
        window.setTimeout(() => {
          suppressNextClickRef.current = false;
        }, 0);

        if (commit) {
          const {
            effectivePinned: curEffectivePinned,
            groupWindows: curGroupWindows,
            onUpdateDockConfig: curUpdateDockConfig,
          } = latestDragContextRef.current;

          if (session.targetZone === 'pinned') {
            const byId = new Map(curEffectivePinned.map((item) => [item.id, item]));
            const seenIds = new Set<string>();
            const seenPaths = new Set<string>();
            const nextPinnedItems: DockPinnedItem[] = [];

            for (const item of session.previewPinned) {
              if (item.pinnedItemId && byId.has(item.pinnedItemId)) {
                if (!seenIds.has(item.pinnedItemId)) {
                  const orig = byId.get(item.pinnedItemId)!;
                  seenIds.add(orig.id);
                  const norm = normalizePath(orig.targetPath);
                  if (norm) seenPaths.add(norm);
                  nextPinnedItems.push(orig);
                }
              } else {
                const norm = normalizePath(item.targetPath);
                if (!norm || !seenPaths.has(norm)) {
                  if (norm) seenPaths.add(norm);
                  nextPinnedItems.push({
                    id: `pin-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                    name: item.name,
                    targetPath: item.targetPath,
                    args: item.args,
                    iconKey: item.iconKey,
                    iconDataUrl: item.iconDataUrl ?? null,
                  });
                }
              }
            }

            for (const orig of curEffectivePinned) {
              if (!seenIds.has(orig.id)) {
                nextPinnedItems.push(orig);
              }
            }

            if (!curGroupWindows) {
              setPinnedSlotOrder(session.previewPinned.map((item) => item.id));
            }
            if (session.sourceZone === 'running') {
              setRunningOrder(session.previewRunning.map((item) => item.id));
            }

            const pinnedChanged =
              nextPinnedItems.length !== curEffectivePinned.length ||
              nextPinnedItems.some((item, idx) => item.id !== curEffectivePinned[idx]?.id);

            if (pinnedChanged) {
              curUpdateDockConfig({ pinnedItems: nextPinnedItems });
            }
          } else {
            setRunningOrder(session.previewRunning.map((item) => item.id));
          }
        }

        syncInteractive();
      };

      const onWindowPointerMove = (ev: PointerEvent) => {
        if (
          ev.pointerId !== undefined &&
          trackedPointerId !== undefined &&
          ev.pointerId !== trackedPointerId
        ) {
          return;
        }

        if (!activeDragRef.current) {
          const pending = pendingDragRef.current;
          if (!pending) return;
          const dist = Math.hypot(
            ev.clientX - pending.startClientX,
            ev.clientY - pending.startClientY,
          );
          if (dist < DRAG_ACTIVATION_PX) return;

          const {
            pinnedEntries: initialPinned,
            extraRunningEntries: initialRunning,
            slotWidth: curSlotWidth,
          } = latestDragContextRef.current;

          const startList = pending.sourceZone === 'pinned' ? initialPinned : initialRunning;
          const startIdx = startList.findIndex((item) => item.id === pending.entryId);
          if (startIdx === -1) {
            finishDrag(false);
            return;
          }

          const containerRect = containerRef.current?.getBoundingClientRect();
          const rawScaleX =
            containerRef.current &&
            containerRef.current.offsetWidth > 0 &&
            containerRect &&
            containerRect.width > 0
              ? containerRect.width / containerRef.current.offsetWidth
              : 1;
          const scaleX = rawScaleX > 0 ? rawScaleX : 1;
          const stepScreenPx = (curSlotWidth + 3) * scaleX;
          const dividerScreenPx = 19 * scaleX;

          const startSlotRect = slotRefs.current.get(pending.entryId)?.getBoundingClientRect();
          const hasDomRects = Boolean(startSlotRect && startSlotRect.width > 0);

          let pinnedCenters: number[];
          let runningCenters: number[];
          let dividerCenterX: number;
          let grabOffset: number;

          if (hasDomRects && startSlotRect) {
            const startCenter = startSlotRect.left + startSlotRect.width * 0.5;
            pinnedCenters = initialPinned.map((item, idx) => {
              const r = slotRefs.current.get(item.id)?.getBoundingClientRect();
              return r && r.width > 0
                ? r.left + r.width * 0.5
                : startCenter + (idx - startIdx) * stepScreenPx;
            });
            runningCenters = initialRunning.map((item, idx) => {
              const r = slotRefs.current.get(item.id)?.getBoundingClientRect();
              return r && r.width > 0
                ? r.left + r.width * 0.5
                : startCenter + (idx - startIdx) * stepScreenPx;
            });
            const divRect = appsDividerRef.current?.getBoundingClientRect();
            dividerCenterX =
              divRect && divRect.width > 0
                ? divRect.left + divRect.width * 0.5
                : pinnedCenters.length > 0
                  ? pinnedCenters[pinnedCenters.length - 1] +
                    stepScreenPx * 0.5 +
                    dividerScreenPx * 0.5
                  : (runningCenters[0] ?? startCenter) -
                    stepScreenPx * 0.5 -
                    dividerScreenPx * 0.5;
            const initialDraggedCenter =
              pending.sourceZone === 'pinned'
                ? (pinnedCenters[startIdx] ?? startCenter)
                : (runningCenters[startIdx] ?? startCenter);
            grabOffset = pending.startClientX - initialDraggedCenter;
          } else {
            grabOffset = 0;
            if (pending.sourceZone === 'pinned') {
              const pinnedOrigin = pending.startClientX - startIdx * stepScreenPx;
              pinnedCenters = initialPinned.map((_, idx) => pinnedOrigin + idx * stepScreenPx);
              dividerCenterX =
                pinnedOrigin +
                (initialPinned.length - 0.5) * stepScreenPx +
                dividerScreenPx * 0.5;
              const runningOrigin =
                pinnedOrigin + initialPinned.length * stepScreenPx + dividerScreenPx;
              runningCenters = initialRunning.map((_, idx) => runningOrigin + idx * stepScreenPx);
            } else {
              const runningOrigin = pending.startClientX - startIdx * stepScreenPx;
              runningCenters = initialRunning.map((_, idx) => runningOrigin + idx * stepScreenPx);
              dividerCenterX = runningOrigin - 0.5 * stepScreenPx - dividerScreenPx * 0.5;
              const pinnedOrigin =
                runningOrigin - dividerScreenPx - initialPinned.length * stepScreenPx;
              pinnedCenters = initialPinned.map((_, idx) => pinnedOrigin + idx * stepScreenPx);
            }
          }

          clearSwitcherOpenTimer();
          closeWindowSwitcherImmediate();
          setTooltip(null);
          setContextMenu(null);
          setPopoverOpen(false);
          setTrayOverflowOpen(false);
          setHoveredItemId(null);
          resetMagnification();

          suppressNextClickRef.current = true;
          dragActiveRef.current = true;
          pendingDragRef.current = null;

          activeDragRef.current = {
            pointerId: trackedPointerId,
            entryId: pending.entryId,
            sourceZone: pending.sourceZone,
            targetZone: pending.sourceZone,
            targetIndex: startIdx,
            scaleX,
            grabOffset,
            stepScreenPx,
            dividerCenterX,
            pinnedCenters,
            runningCenters,
            initialPinned,
            initialRunning,
            previewPinned: initialPinned,
            previewRunning: initialRunning,
            offsetX: 0,
          };
          syncInteractive();
        }

        const session = activeDragRef.current;
        if (!session) return;
        const evaluated = evaluateDragSession(session, ev.clientX);
        session.targetZone = evaluated.targetZone;
        session.targetIndex = evaluated.targetIndex;
        session.previewPinned = evaluated.previewPinned;
        session.previewRunning = evaluated.previewRunning;
        session.offsetX = evaluated.offsetX;

        setDragState({
          entryId: session.entryId,
          targetZone: evaluated.targetZone,
          previewPinned: evaluated.previewPinned,
          previewRunning: evaluated.previewRunning,
          offsetX: evaluated.offsetX,
        });
      };

      const onWindowPointerUp = (ev: PointerEvent) => {
        if (
          ev.pointerId !== undefined &&
          trackedPointerId !== undefined &&
          ev.pointerId !== trackedPointerId
        ) {
          return;
        }
        finishDrag(true);
      };

      const onWindowPointerCancel = (ev: PointerEvent) => {
        if (
          ev.pointerId !== undefined &&
          trackedPointerId !== undefined &&
          ev.pointerId !== trackedPointerId
        ) {
          return;
        }
        finishDrag(false);
      };

      const onWindowKeyDown = (ev: KeyboardEvent) => {
        if (ev.key === 'Escape') {
          finishDrag(false);
        }
      };

      window.addEventListener('pointermove', onWindowPointerMove);
      window.addEventListener('pointerup', onWindowPointerUp);
      window.addEventListener('pointercancel', onWindowPointerCancel);
      window.addEventListener('keydown', onWindowKeyDown);

      cleanupDragListenersRef.current = () => {
        window.removeEventListener('pointermove', onWindowPointerMove);
        window.removeEventListener('pointerup', onWindowPointerUp);
        window.removeEventListener('pointercancel', onWindowPointerCancel);
        window.removeEventListener('keydown', onWindowKeyDown);
        cleanupDragListenersRef.current = null;
      };
    },
    [clearSwitcherOpenTimer, closeWindowSwitcherImmediate, resetMagnification, syncInteractive],
  );

  const handleAppClick = useCallback(
    (entry: ResolvedDockAppEntry, buttonEl: HTMLButtonElement) => {
      if (suppressNextClickRef.current) {
        suppressNextClickRef.current = false;
        return;
      }
      playDockIconClick(buttonEl);
      setContextMenu(null);
      setPopoverOpen(false);
      setTrayOverflowOpen(false);
      setTooltip(null);

      const notificationIds = notificationsByEntry.get(entry.id);
      if (notificationIds) {
        setAcknowledgedNotifications((previous) => new Set([...previous, ...notificationIds]));
      }
      const pending = entry.runningWindows.filter(
        (win): win is DockRunningWindow & { attentionToken: number } =>
          win.attentionToken !== undefined && !acknowledgedAttention.has(win.attentionToken),
      );
      const pendingWindow = pending[0];
      if (pendingWindow) {
        const tokens = pending.map((win) => win.attentionToken);
        setAcknowledgedAttention((previous) => new Set([...previous, ...tokens]));
        closeWindowSwitcherImmediate();
        lastCycledHwndRef.current = { entryId: entry.id, hwnd: pendingWindow.hwnd };
        onDockAction('focus', { hwnd: pendingWindow.hwnd, acknowledgeAttention: tokens });
        return;
      }

      if (entry.runningWindows.length >= 2) {
        clearSwitcherOpenTimer();
        clearSwitcherCloseTimer();
        const anchorX = computeAnchorX(buttonEl);
        const isPickerAlreadyOpen = windowSwitcher?.entryId === entry.id;
        setWindowSwitcher({ entryId: entry.id, anchorX });

        const windows = entry.runningWindows;
        if (!isPickerAlreadyOpen && !entry.isActive) {
          const targetWin = entry.primaryWindow ?? windows[0];
          if (targetWin) {
            lastCycledHwndRef.current = { entryId: entry.id, hwnd: targetWin.hwnd };
            onDockAction('focus', { hwnd: targetWin.hwnd });
          }
          return;
        }

        const currentActiveHwnd =
          lastCycledHwndRef.current?.entryId === entry.id
            ? lastCycledHwndRef.current.hwnd
            : windows.find((w) => w.isActive)?.hwnd;
        const activeIdx = currentActiveHwnd
          ? windows.findIndex((w) => w.hwnd === currentActiveHwnd)
          : -1;
        const nextWin = windows[(activeIdx + 1) % windows.length];
        if (nextWin) {
          lastCycledHwndRef.current = { entryId: entry.id, hwnd: nextWin.hwnd };
          onDockAction('focus', { hwnd: nextWin.hwnd });
        }
        return;
      }

      closeWindowSwitcherImmediate();
      onDockAction('activate', {
        hwnd: entry.primaryWindow?.hwnd,
        exePath: entry.primaryWindow?.exePath || entry.targetPath,
        args: entry.args,
      });
    },
    [
      acknowledgedAttention,
      clearSwitcherCloseTimer,
      clearSwitcherOpenTimer,
      closeWindowSwitcherImmediate,
      computeAnchorX,
      notificationsByEntry,
      onDockAction,
      windowSwitcher?.entryId,
    ],
  );

  const handleAppAuxClick = useCallback(
    (e: React.MouseEvent<HTMLButtonElement>, entry: ResolvedDockAppEntry) => {
      if (e.button !== 1) return;
      e.preventDefault();
      e.stopPropagation();
      playDockIconClick(e.currentTarget);
      onDockAction('launch', {
        exePath: entry.primaryWindow?.exePath || entry.targetPath,
        args: entry.args,
      });
    },
    [onDockAction],
  );

  const handleAppContextMenu = useCallback(
    (e: React.MouseEvent<HTMLButtonElement>, entry: ResolvedDockAppEntry) => {
      e.preventDefault();
      e.stopPropagation();
      const centerX = computeAnchorX(e.currentTarget);
      closeWindowSwitcherImmediate();
      setTooltip(null);
      setPopoverOpen(false);
      setTrayOverflowOpen(false);
      setContextMenu({ entry, centerX });
    },
    [closeWindowSwitcherImmediate, computeAnchorX],
  );

  const handleAppsStripWheel = useCallback((e: React.WheelEvent<HTMLDivElement>) => {
    if (e.ctrlKey || e.deltaY === 0 || e.deltaX !== 0) return;
    const el = e.currentTarget;
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? el.clientWidth : 1;
    el.scrollLeft += e.deltaY * unit;
  }, []);

  const updateAppsScrollEdges = useCallback(() => {
    const el = appsStripRef.current;
    if (!el) return;
    el.toggleAttribute('data-scroll-left', el.scrollLeft > 1);
    el.toggleAttribute('data-scroll-right', el.scrollLeft + el.clientWidth < el.scrollWidth - 1);
  }, []);

  const handleAppsStripScroll = useCallback(() => {
    updateAppsScrollEdges();
    setTooltip(null);
    setContextMenu(null);
    closeWindowSwitcherImmediate();
    resetMagnification();
  }, [closeWindowSwitcherImmediate, resetMagnification, updateAppsScrollEdges]);

  useLayoutEffect(updateAppsScrollEdges, [
    appIconSize, hasAppsDivider, isHidden, layoutWidths, needsAppsScroll, totalAppSlots, updateAppsScrollEdges,
  ]);

  const handleStatusPillWheel = useCallback(
    (e: React.WheelEvent<HTMLButtonElement>) => {
      if (!onSetVolume || e.deltaY === 0) return;
      e.stopPropagation();
      const current = isMuted ? 0 : volumeLevel;
      const step = e.deltaY < 0 ? 0.05 : -0.05;
      const next = Math.round(Math.min(1, Math.max(0, current + step)) * 100) / 100;
      onSetVolume(next, next === 0);
    },
    [isMuted, onSetVolume, volumeLevel],
  );

  const handleTogglePin = useCallback(
    (entry: ResolvedDockAppEntry) => {
      if (entry.isPinned) {
        const nextPinned = effectivePinned.filter((item) => {
          if (item.id === entry.id || (entry.pinnedItemId && item.id === entry.pinnedItemId)) {
            return false;
          }
          const a = normalizePath(item.targetPath);
          const b = normalizePath(entry.targetPath);
          return !(a && b && a === b);
        });
        onUpdateDockConfig({ pinnedItems: nextPinned });
      } else {
        const newPinned: DockPinnedItem = {
          id: `pin-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          name: entry.name,
          targetPath: entry.targetPath,
          args: entry.args,
          iconKey: entry.iconKey,
          iconDataUrl: entry.iconDataUrl ?? null,
        };
        const alreadyExists = effectivePinned.some(
          (item) =>
            normalizePath(item.targetPath) &&
            normalizePath(item.targetPath) === normalizePath(newPinned.targetPath),
        );
        if (!alreadyExists) {
          onUpdateDockConfig({ pinnedItems: [...effectivePinned, newPinned] });
        }
      }
      setContextMenu(null);
    },
    [effectivePinned, onUpdateDockConfig],
  );

  if (isHidden) {
    return null;
  }

  const isTucked = visibilityState === 'tucked';
  const attentionBounceEnabled =
    config.dock.attentionBounce !== false && visibilityState === 'visible' && !dragState;
  const switcherHalfWidth = activeSwitcherEntry?.runningWindows.length === 1 ? 132 : 247;
  const popoverSurfaceClass = isLight
    ? 'bg-white/84 text-slate-900 border-white/80 shadow-[0_10px_28px_-6px_rgba(15,23,42,0.22)]'
    : 'bg-slate-900/86 text-slate-50 border-white/18 shadow-[0_12px_30px_-6px_rgba(0,0,0,0.58)]';

  const renderAppSlot = (entry: ResolvedDockAppEntry) => {
    const isDraggedSlot = dragState?.entryId === entry.id;
    const isDragSessionActive = Boolean(dragState);
    const isHovered =
      !isDragSessionActive &&
      (hoveredItemId === entry.id || windowSwitcher?.entryId === entry.id);
    const winCount = entry.runningWindows.length;
    const needsAttention =
      notificationsByEntry.has(entry.id) ||
      entry.runningWindows.some(
        ({ attentionToken }) =>
          attentionToken !== undefined && !acknowledgedAttention.has(attentionToken),
      );
    const rawSubtitle = entry.primaryWindow?.title?.trim();
    const subtitle =
      rawSubtitle && rawSubtitle.toLowerCase() !== entry.name.trim().toLowerCase()
        ? rawSubtitle
        : undefined;
    const ariaText =
      !groupWindows && subtitle
        ? `${entry.name} — ${subtitle}`
        : winCount >= 2
          ? `${entry.name} (${winCount} cửa sổ)`
          : entry.name;

    return (
      <div
        key={entry.id}
        ref={registerSlotRef(entry.id)}
        data-dock-slot-id={entry.id}
        data-dragging={isDraggedSlot ? 'true' : undefined}
        className="relative flex flex-col items-center justify-end shrink-0"
        style={{
          width: slotWidth,
          height: slotHeight,
          zIndex: isDraggedSlot ? 45 : undefined,
        }}
      >
        <motion.div
          layout={
            isDragSessionActive && !isDraggedSlot && !runtime.frozen && !isEcoActive
              ? 'position'
              : false
          }
          transition={{ type: 'spring', stiffness: 520, damping: 38, mass: 0.6 }}
          className="flex flex-col items-center justify-end"
          style={
            isDraggedSlot && dragState
              ? {
                  transform: `translate3d(${dragState.offsetX.toFixed(2)}px, -7px, 0px) scale(1.08)`,
                  filter: 'drop-shadow(0 10px 18px rgba(15, 23, 42, 0.36))',
                }
              : undefined
          }
        >
          <button
            ref={registerMagTargetRef(entry.id)}
            type="button"
            aria-label={needsAttention ? `${ariaText}, có thông báo` : ariaText}
            aria-current={entry.isActive ? true : undefined}
            onPointerDown={(e) => handleAppPointerDown(e, entry)}
            onMouseDown={(e) => {
              if (e.button === 1) {
                e.preventDefault();
              }
            }}
            onClick={(e) => handleAppClick(entry, e.currentTarget)}
            onAuxClick={(e) => handleAppAuxClick(e, entry)}
            onContextMenu={(e) => handleAppContextMenu(e, entry)}
            onPointerEnter={(e) => {
              if (e.pointerType !== 'touch') handleAppSlotPointerEnter(entry, subtitle, e.currentTarget);
            }}
            onPointerLeave={() => handleAppSlotPointerLeave(entry)}
            className={`liquid-dock-icon-button ${
              isDraggedSlot ? 'cursor-grabbing' : 'cursor-pointer'
            }`}
            style={{
              width: buttonSize,
              height: buttonSize,
              transformOrigin: 'bottom center',
              touchAction: 'none',
            }}
          >
            <span
              className="liquid-dock-icon-art"
              data-attention={needsAttention ? (attentionBounceEnabled ? 'bounce' : 'still') : undefined}
            >
              <SquircleAppIcon
                name={entry.name}
                processName={entry.processName}
                targetPath={entry.targetPath}
                iconKey={entry.iconKey}
                iconDataUrl={entry.iconDataUrl}
                iconStyle={config.dock.iconStyle}
                theme={theme}
                size={appIconSize}
                active={entry.isActive}
                hovered={isHovered || isDraggedSlot}
              />
            </span>

            {winCount >= 2 && (
              <span aria-hidden="true" className="liquid-dock-window-count">{winCount}</span>
            )}
          </button>

          <span aria-hidden="true" className="liquid-dock-indicator" data-running={entry.isRunning} data-active={entry.isActive} />
        </motion.div>
      </div>
    );
  };

  return (
    <div
      ref={containerRef}
      data-theme={theme}
      data-preview={previewMode ? 'true' : undefined}
      className={`relative w-full h-full flex items-end justify-center select-none pointer-events-none ${
        isLight ? 'liquid-theme-light' : 'liquid-theme-dark'
      }`}
    >
      {/* Floating Hover Tooltip — positioned cleanly above the Dock */}
      <AnimatePresence>
        {tooltip && !contextMenu && !popoverOpen && !activeSwitcherEntry && !isTucked && (
          <div
            key={tooltip.id}
            className="pointer-events-none absolute bottom-[74px] z-30"
            style={{
              left: `clamp(min(168px, 50%), ${Math.round(tooltip.centerX)}px, max(50%, calc(100% - 168px)))`,
              transform: 'translateX(-50%)',
            }}
          >
            <motion.div
              initial={{ opacity: 0, y: 4, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 3, scale: 0.96 }}
              transition={{ duration: 0.14, ease: [0.22, 1, 0.36, 1] }}
              className={`liquid-dock-popover flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-[11px] leading-tight whitespace-nowrap max-w-[min(320px,calc(100vw-16px))] ${popoverSurfaceClass}`}
            >
              <span className="min-w-0 truncate font-semibold tracking-tight">{tooltip.label}</span>
              {tooltip.subtitle && (
                <>
                  <span className="opacity-35">•</span>
                  <span className="opacity-70 truncate max-w-[185px] font-normal">
                    {tooltip.subtitle}
                  </span>
                </>
              )}
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      <AnimatePresence onExitComplete={onOverlayLayoutChange}>
        {windowSwitcher && activeSwitcherEntry && !contextMenu && !popoverOpen && !isTucked && (
          <div
            key={`switcher-${activeSwitcherEntry.id}`}
            onPointerEnter={() => {
              switcherHoveredRef.current = true;
              clearSwitcherCloseTimer();
              syncInteractive();
            }}
            onPointerLeave={() => {
              switcherHoveredRef.current = false;
              scheduleCloseWindowSwitcher(220);
              syncInteractive();
            }}
            className="pointer-events-auto absolute bottom-[69px] pb-[7px] z-50"
            style={{
              left: `clamp(min(${switcherHalfWidth}px, 50%), ${Math.round(windowSwitcher.anchorX)}px, max(50%, calc(100% - ${switcherHalfWidth}px)))`,
              transform: 'translateX(-50%)',
            }}
          >
            <WindowSwitcherPopover
              appName={activeSwitcherEntry.name}
              processName={activeSwitcherEntry.processName}
              targetPath={activeSwitcherEntry.targetPath}
              iconKey={activeSwitcherEntry.iconKey}
              iconDataUrl={activeSwitcherEntry.iconDataUrl}
              iconStyle={config.dock.iconStyle}
              theme={theme}
              isActive={activeSwitcherEntry.isActive}
              windows={activeSwitcherEntry.runningWindows}
              capturePreviews={!previewMode}
              onFocusWindow={(hwnd) => {
                lastCycledHwndRef.current = { entryId: activeSwitcherEntry.id, hwnd };
                onDockAction('focus', { hwnd });
              }}
              onCloseWindow={(hwnd) => onDockAction('close', { hwnd })}
              onLaunchNew={() =>
                onDockAction('launch', {
                  exePath:
                    activeSwitcherEntry.primaryWindow?.exePath || activeSwitcherEntry.targetPath,
                  args: activeSwitcherEntry.args,
                })
              }
              onClosePopover={closeWindowSwitcherImmediate}
            />
          </div>
        )}
      </AnimatePresence>

      <AnimatePresence onExitComplete={onOverlayLayoutChange}>
        {contextMenu && !isTucked && (
          <div
            key={contextMenu.entry.id}
            className="pointer-events-none absolute bottom-[72px] z-40"
            style={{
              left: `clamp(min(${contextMenuHalfWidth}px, 50%), ${Math.round(contextMenu.centerX)}px, max(50%, calc(100% - ${contextMenuHalfWidth}px)))`,
              transform: 'translateX(-50%)',
            }}
          >
            <motion.div
              ref={contextMenuElRef}
              data-dock-context-menu="true"
              initial={{ opacity: 0, y: 6, scale: 0.95 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 5, scale: 0.95 }}
              transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
              className={`liquid-dock-popover pointer-events-auto flex w-max max-w-[calc(100vw-16px)] items-center gap-1 px-1.5 py-1 rounded-full border text-[11.5px] whitespace-nowrap ${popoverSurfaceClass}`}
            >
              <span className="px-2 text-[11px] font-semibold opacity-75 max-w-[110px] truncate">
                {contextMenu.entry.name}
              </span>
              <span className={isLight ? 'w-px h-3.5 bg-slate-900/12' : 'w-px h-3.5 bg-white/15'} />

              <button
                type="button"
                onClick={() => {
                  onDockAction('launch', {
                    exePath: contextMenu.entry.primaryWindow?.exePath || contextMenu.entry.targetPath,
                    args: contextMenu.entry.args,
                  });
                  setContextMenu(null);
                }}
                className={`flex items-center gap-1.5 px-2.5 py-1 rounded-full font-medium transition-colors cursor-pointer ${
                  isLight ? 'hover:bg-slate-900/8' : 'hover:bg-white/12'
                }`}
              >
                <ExternalLink className="w-3.5 h-3.5 text-sky-500" />
                <span>Mở cửa sổ mới</span>
              </button>

              <button
                type="button"
                onClick={() => handleTogglePin(contextMenu.entry)}
                className={`flex items-center gap-1.5 px-2.5 py-1 rounded-full font-medium transition-colors cursor-pointer ${
                  isLight ? 'hover:bg-slate-900/8' : 'hover:bg-white/12'
                }`}
              >
                {contextMenu.entry.isPinned ? (
                  <>
                    <PinOff className="w-3.5 h-3.5 text-amber-500" />
                    <span>Bỏ ghim</span>
                  </>
                ) : (
                  <>
                    <Pin className="w-3.5 h-3.5 text-emerald-500" />
                    <span>Ghim vào Dock</span>
                  </>
                )}
              </button>

              {contextMenu.entry.isRunning && contextMenu.entry.primaryWindow?.hwnd && (
                <button
                  type="button"
                  onClick={() => {
                    onDockAction('close', { hwnd: contextMenu.entry.primaryWindow!.hwnd });
                    setContextMenu(null);
                  }}
                  className={`flex items-center gap-1.5 px-2.5 py-1 rounded-full font-medium transition-colors cursor-pointer ${
                    isLight
                      ? 'text-rose-600 hover:bg-rose-500/12'
                      : 'text-rose-400 hover:bg-rose-500/18'
                  }`}
                >
                  <XCircle className="w-3.5 h-3.5" />
                  <span>Đóng ứng dụng</span>
                </button>
              )}

              <button
                type="button"
                aria-label="Đóng menu"
                onClick={() => setContextMenu(null)}
                className={`flex items-center justify-center w-6 h-6 rounded-full transition-colors cursor-pointer opacity-70 hover:opacity-100 ${
                  isLight ? 'hover:bg-slate-900/8' : 'hover:bg-white/12'
                }`}
              >
                <X className="w-3 h-3" />
              </button>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Tucked Smart Auto-Hide Frosted Glass Peek Handle */}
      <AnimatePresence>
        {isTucked && (
          <motion.div
            key="dock-peek-handle"
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 0.92, y: 0 }}
            exit={{ opacity: 0, y: 6 }}
            transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
            onPointerEnter={() => {
              if (previewMode) {
                onLocalPeekChange?.(true);
              }
            }}
            className={`absolute bottom-[3px] z-20 flex items-center justify-center px-6 py-2 ${
              previewMode ? 'pointer-events-auto cursor-pointer' : 'pointer-events-none'
            }`}
          >
            <div data-theme={theme} className="liquid-dock-peek-handle" />
          </motion.div>
        )}
      </AnimatePresence>

      <div data-dock-frame="true" className="liquid-dock-frame">
        <AnimatePresence onExitComplete={onOverlayLayoutChange}>
          {popoverOpen && !isTucked && (
            <div
              key="dock-system-tray-popover"
              className="pointer-events-none absolute bottom-[76px] right-2 z-50"
            >
              <SystemTrayPopover
                systemStatus={effectiveSystemStatus}
                volume={volumeLevel}
                muted={isMuted}
                theme={theme}
                previewMode={previewMode}
                onSetVolume={(level, mute) => onSetVolume?.(level, mute)}
                onSystemControl={(action, val) => onSystemControl?.(action, val)}
                onClose={() => setPopoverOpen(false)}
              />
            </div>
          )}

          {trayOverflowOpen && !isTucked && (
            <div
              key="dock-tray-overflow-popover"
              className="pointer-events-none absolute bottom-[76px] right-2 z-50"
            >
              <TrayOverflowPopover
                items={trayIcons}
                theme={theme}
                onAction={(id, action, pos) => onTrayIconAction?.(id, action, pos)}
                onRefresh={onRefreshTrayIcons}
                onOpenWindowsTray={
                  onSystemControl
                    ? () => onSystemControl('openTrayOverflow')
                    : undefined
                }
                onClose={() => setTrayOverflowOpen(false)}
              />
            </div>
          )}
        </AnimatePresence>

        <motion.div
          data-dock-shell="true"
          initial={false}
          animate={
            isTucked
              ? { y: 86, opacity: 0, scale: 0.94 }
              : { y: 0, opacity: 1, scale: 1 }
          }
          transition={
            reduceMotion ? { duration: 0 } : runtime.frozen || isEcoActive
              ? { duration: 0.16, ease: 'easeOut' }
              : { type: 'spring', stiffness: 380, damping: 32, mass: 0.8 }
          }
          onAnimationComplete={onOverlayLayoutChange}
          onPointerEnter={handleDockPointerEnter}
          onPointerLeave={handleDockPointerLeave}
          onPointerMove={handleDockPointerMove}
          className={`liquid-dock-shell relative z-40 ${isTucked ? 'pointer-events-none' : 'pointer-events-auto'}`}
        >
          {/* Keep the glass surface below the icons so the hover lift can extend above it. */}
          <div
            aria-hidden="true"
            className="absolute inset-0 pointer-events-none"
            style={{ borderRadius: 'inherit' }}
          >
            <LiquidGlassSurface
              theme={theme}
              wallpaperUrl={wallpaperUrl}
              blurredUrlBase={blurredUrlBase}
              wallpaperStyle={wallpaperStyle}
              position={dockPosition}
              monitorSize={monitorSize}
              blur={config.glassBlur}
              refraction={0}
              opacity={config.glassOpacity}
              variant="pill"
              interactive={false}
              className="w-full h-full liquid-dock-capsule"
            >
              <span className="sr-only">Liquid Glass Dock Surface</span>
            </LiquidGlassSurface>
          </div>

          <div className="liquid-dock-row relative z-10">
            {/* Compact Windows Start Launcher */}
            <div
              ref={registerSlotRef('dock-start')}
              className="relative flex flex-col items-center justify-end shrink-0"
              style={{ width: slotWidth, height: slotHeight }}
            >
              <button
                ref={registerMagTargetRef('dock-start')}
                type="button"
                aria-label="Windows Start"
                onClick={(e) => {
                  playDockIconClick(e.currentTarget);
                  closeWindowSwitcherImmediate();
                  setContextMenu(null);
                  setPopoverOpen(false);
                  setTrayOverflowOpen(false);
                  onDockAction('openStart');
                }}
                onPointerEnter={(e) =>
                  showItemTooltip('dock-start', 'Windows Start', 'Mở trình khởi chạy', e.currentTarget)
                }
                onPointerLeave={() => clearItemTooltip('dock-start')}
                className="liquid-dock-icon-button cursor-pointer"
                style={{
                  width: buttonSize,
                  height: buttonSize,
                  transformOrigin: 'bottom center',
                }}
              >
                <SquircleAppIcon
                  name="Start"
                  iconKey="start"
                  iconStyle={config.dock.iconStyle}
                  theme={theme}
                  size={appIconSize}
                  hovered={hoveredItemId === 'dock-start'}
                />
              </button>
              <span className="liquid-dock-indicator" aria-hidden="true" />
            </div>

            {totalAppSlots > 0 && (
              <>
                <span className="liquid-dock-divider" aria-hidden="true" />
                <div
                  ref={appsStripRef}
                  role="group"
                  aria-label="Ứng dụng trên Dock"
                  data-scrollable={needsAppsScroll}
                  onWheel={needsAppsScroll ? handleAppsStripWheel : undefined}
                  onScroll={needsAppsScroll ? handleAppsStripScroll : undefined}
                  className="liquid-dock-apps"
                >
                  {displayPinnedEntries.map(renderAppSlot)}
                  {hasAppsDivider && (
                    <span ref={appsDividerRef} className="liquid-dock-divider" aria-hidden="true" />
                  )}
                  {displayRunningEntries.map(renderAppSlot)}
                </div>
              </>
            )}

            <span className="liquid-dock-divider" aria-hidden="true" />

            <div ref={utilitiesRef} className="liquid-dock-utilities">
              <button
                type="button"
                data-dock-tray-overflow-btn="true"
                aria-label="Hiện biểu tượng ẩn của Windows"
                aria-expanded={trayOverflowOpen}
                aria-haspopup="dialog"
                title="Ứng dụng chạy nền"
                onClick={(e) => {
                  e.stopPropagation();
                  closeWindowSwitcherImmediate();
                  setContextMenu(null);
                  setTooltip(null);
                  setPopoverOpen(false);
                  setTrayOverflowOpen((prev) => !prev);
                }}
                onPointerEnter={(e) =>
                  showItemTooltip(
                    'dock-tray-overflow',
                    'Ứng dụng chạy nền',
                    trayIcons.length > 0 ? `${trayIcons.length} biểu tượng` : 'Khay hệ thống',
                    e.currentTarget,
                  )
                }
                onPointerLeave={() => clearItemTooltip('dock-tray-overflow')}
                className="liquid-dock-utility-button"
              >
                <ChevronUp aria-hidden="true" />
              </button>

              <button
                type="button"
                data-dock-status-pill="true"
                aria-label="Trạng thái hệ thống & Cài đặt nhanh"
                aria-expanded={popoverOpen}
                aria-haspopup="dialog"
                onClick={(e) => {
                  e.stopPropagation();
                  closeWindowSwitcherImmediate();
                  setContextMenu(null);
                  setTooltip(null);
                  setTrayOverflowOpen(false);
                  setPopoverOpen((prev) => !prev);
                }}
                onWheel={handleStatusPillWheel}
                onPointerEnter={(e) =>
                  showItemTooltip(
                    'dock-system-tray',
                    'Cài đặt nhanh',
                    `Âm lượng ${volumePct}% · Cuộn để chỉnh`,
                    e.currentTarget,
                  )
                }
                onPointerLeave={() => clearItemTooltip('dock-system-tray')}
                className="liquid-dock-status"
              >
                {networkStatus === 'ethernet' ? <Cable aria-hidden="true" /> :
                  networkStatus === 'wifi' ? <Wifi aria-hidden="true" /> : <WifiOff aria-hidden="true" className="opacity-55" />}
                {isMuted || volumePct === 0 ? <VolumeX aria-hidden="true" /> :
                  volumePct < 50 ? <Volume1 aria-hidden="true" /> : <Volume2 aria-hidden="true" />}
                {batteryPct !== null && (
                  <span className="liquid-dock-battery" data-low={batteryPct <= 20} data-charging={isBatteryCharging}>
                    {isBatteryCharging ? <BatteryCharging aria-hidden="true" /> : <Battery aria-hidden="true" />}
                    <span>{batteryPct}%</span>
                  </span>
                )}
              </button>
              <DockClock />
            </div>
          </div>
        </motion.div>
      </div>
    </div>
  );
});

export default LiquidGlassDock;
