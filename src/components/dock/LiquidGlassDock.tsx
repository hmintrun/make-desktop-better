import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Battery,
  BatteryCharging,
  Bluetooth,
  Cable,
  ExternalLink,
  Gem,
  Leaf,
  Pin,
  PinOff,
  Plus,
  SlidersHorizontal,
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
  DockAppsSnapshot,
  DockConfig,
  DockPinnedItem,
  DockRunningWindow,
  ResolvedTheme,
  SystemControlAction,
  SystemStatusState,
  TelemetryState,
  WallpaperInfo,
  WorkspaceRuntimeState,
} from '../../lib/types';
import type { DockVisibilityState } from '../../lib/eco';
import type { BuiltinSceneId } from '../../lib/scenes';
import { LiquidGlassSurface } from '../glass/LiquidGlassSurface';
import { SquircleAppIcon, resolveCuratedAppKey } from './SquircleAppIcon';
import { SystemTrayPopover } from './SystemTrayPopover';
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
  wallpaperStyle?: WallpaperInfo['style'];
  dockPosition?: { x: number; y: number };
  monitorSize?: { width: number; height: number };
  visibilityState: DockVisibilityState;
  previewMode?: boolean;
  systemStatus?: SystemStatusState | null;
  audio?: Pick<AudioSpectrumState, 'volume' | 'muted'> | null;
  telemetry?: Pick<TelemetryState, 'batteryPercent' | 'batteryCharging' | 'batteryAcOnline'> | null;
  onDockAction: (
    action: 'activate' | 'focus' | 'launch' | 'close' | 'openStart',
    payload?: { hwnd?: string; exePath?: string; args?: string },
  ) => void;
  onUpdateDockConfig: (patch: Partial<DockConfig>) => void;
  onApplyScene?: (scene: BuiltinSceneId) => void;
  onToggleEco: () => void;
  onPickApp: () => void;
  onOpenControlCenter: () => void;
  onSetVolume?: (level?: number, mute?: boolean) => void;
  onSystemControl?: (action: SystemControlAction, value?: number) => void;
  onPopoverOpenChange?: (open: boolean) => void;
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
  wallpaperStyle = 'fill',
  dockPosition = { x: 400, y: 980 },
  monitorSize = { width: 1920, height: 1080 },
  visibilityState,
  previewMode = false,
  systemStatus = null,
  audio = null,
  telemetry = null,
  onDockAction,
  onUpdateDockConfig,
  onToggleEco,
  onPickApp,
  onOpenControlCenter,
  onSetVolume,
  onSystemControl,
  onPopoverOpenChange,
  onHoverInteractive,
  onLocalPeekChange,
}: LiquidGlassDockProps) {
  const isLight = theme === 'light';
  const isEcoActive = runtime.effectivePerformanceMode === 'ultraLight';
  const isCrystal = config.dock.iconStyle === 'crystal-mono';
  // The dock can still receive input while Eco pauses the covered desktop canvas.
  const magnificationAllowed =
    visibilityState === 'visible' && config.dock.magnification && !isEcoActive;

  const containerRef = useRef<HTMLDivElement | null>(null);
  const capsuleRef = useRef<HTMLDivElement | null>(null);
  const sheenRef = useRef<HTMLDivElement | null>(null);
  const appsDividerRef = useRef<HTMLSpanElement | null>(null);
  const slotRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const magTargetRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const rafRef = useRef<number | null>(null);
  const pointerClientXRef = useRef<number | null>(null);

  const dockHoveredRef = useRef(false);
  const switcherHoveredRef = useRef(false);
  const contextOpenRef = useRef(false);
  const popoverOpenRef = useRef(false);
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
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [windowSwitcher, setWindowSwitcher] = useState<WindowSwitcherState | null>(null);
  const [runningOrder, setRunningOrder] = useState<string[]>([]);
  const [pinnedSlotOrder, setPinnedSlotOrder] = useState<string[]>([]);
  const [dragState, setDragState] = useState<DragRenderState | null>(null);

  const effectiveSystemStatus = systemStatus ?? FALLBACK_SYSTEM_STATUS;
  const volumeLevel = Math.min(1, Math.max(0, audio?.volume ?? 0.68));
  const isMuted = Boolean(audio?.muted);
  const volumePct = isMuted ? 0 : Math.round(volumeLevel * 100);
  const batteryPct = Math.round(Math.min(100, Math.max(0, telemetry?.batteryPercent ?? 94)));
  const isBatteryCharging = Boolean(telemetry?.batteryCharging || telemetry?.batteryAcOnline);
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

  useEffect(() => {
    lastCycledHwndRef.current = null;
  }, [dockApps.running]);

  const activeSwitcherEntry = useMemo(() => {
    if (!windowSwitcher) return null;
    const found = allAppEntries.find((e) => e.id === windowSwitcher.entryId);
    if (!found || found.runningWindows.length < 2) return null;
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

  // Dynamic macOS Auto-Shrink Icon Sizing so 20+ open apps fit cleanly with zero clipping
  const totalAppSlots = displayPinnedEntries.length + displayRunningEntries.length;
  const reservedChromeWidth = 365;
  const dockMaxViewportW = Math.min(1760, Math.max(480, monitorSize.width - 24));
  const availableAppsWidth = Math.max(220, dockMaxViewportW - reservedChromeWidth);

  const appIconSize = useMemo(() => {
    const candidates = [40, 36, 32, 28] as const;
    const densityCap =
      totalAppSlots >= 21 ? 28 : totalAppSlots >= 16 ? 32 : totalAppSlots >= 13 ? 36 : 40;
    const extraDividerW = displayRunningEntries.length > 0 ? 16 : 0;
    for (const candidate of candidates) {
      if (candidate > densityCap) continue;
      if (totalAppSlots * (candidate + 7) + extraDividerW <= availableAppsWidth) {
        return candidate;
      }
    }
    return 28;
  }, [availableAppsWidth, displayRunningEntries.length, totalAppSlots]);

  const slotWidth = appIconSize + 4;
  const slotHeight = appIconSize + 6;
  const buttonSize = appIconSize + 2;
  const estimatedAppsRowWidth =
    totalAppSlots * (slotWidth + 3) + (displayRunningEntries.length > 0 ? 16 : 0);
  const needsAppsScroll = totalAppSlots > 26 || estimatedAppsRowWidth > availableAppsWidth;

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
              windowSwitcherOpenRef.current ||
              dragActiveRef.current);
      if (lastInteractiveRef.current !== next) {
        lastInteractiveRef.current = next;
        onHoverInteractive(next);
      }
    },
    [onHoverInteractive, visibilityState],
  );

  useEffect(() => {
    const hasWindowSwitcher = Boolean(windowSwitcher && activeSwitcherEntry);
    const isDragging = Boolean(dragState);
    contextOpenRef.current = Boolean(contextMenu);
    popoverOpenRef.current = popoverOpen;
    windowSwitcherOpenRef.current = hasWindowSwitcher;
    dragActiveRef.current = isDragging;
    onPopoverOpenChange?.(popoverOpen || Boolean(contextMenu) || hasWindowSwitcher || isDragging);
    syncInteractive();
  }, [activeSwitcherEntry, contextMenu, dragState, onPopoverOpenChange, popoverOpen, syncInteractive, windowSwitcher]);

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
        contextOpenRef.current ||
        windowSwitcherOpenRef.current ||
        dragActiveRef.current
      ) {
        onPopoverOpenChange?.(false);
      }
      onHoverInteractive(false);
    };
  }, [clearSwitcherCloseTimer, clearSwitcherOpenTimer, onHoverInteractive, onPopoverOpenChange]);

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
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    magTargetRefs.current.forEach((el) => {
      el.style.transition = 'transform 190ms cubic-bezier(0.22, 1, 0.36, 1)';
      el.style.transform = 'translate3d(0px, 0px, 0px) scale(1)';
      el.style.zIndex = '1';
    });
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
    const radius = 116;
    const maxScale = 1.32;
    const maxLift = 10;
    const maxSpread = 4.5;

    slotRefs.current.forEach((slotEl, id) => {
      const targetEl = magTargetRefs.current.get(id);
      if (!targetEl) return;
      const rect = slotEl.getBoundingClientRect();
      const centerX = rect.left + rect.width * 0.5;
      const delta = centerX - px;
      const dist = Math.abs(delta);

      if (dist < radius) {
        const norm = dist / radius;
        const cosVal = Math.cos(norm * Math.PI * 0.5);
        const ease = cosVal * cosVal;
        const scale = 1 + (maxScale - 1) * ease;
        const lift = maxLift * ease;
        const spread = Math.sign(delta) * Math.sin(norm * Math.PI) * maxSpread;
        targetEl.style.transition = 'transform 45ms linear';
        targetEl.style.transform = `translate3d(${spread.toFixed(2)}px, ${(-lift).toFixed(2)}px, 0px) scale(${scale.toFixed(3)})`;
        targetEl.style.zIndex = String(10 + Math.round(ease * 20));
      } else {
        targetEl.style.transition = 'transform 110ms ease-out';
        targetEl.style.transform = 'translate3d(0px, 0px, 0px) scale(1)';
        targetEl.style.zIndex = '1';
      }
    });
  }, [magnificationAllowed]);

  const handleDockPointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (capsuleRef.current && sheenRef.current) {
        const rect = capsuleRef.current.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          const mx = ((e.clientX - rect.left) / rect.width) * 100;
          const my = ((e.clientY - rect.top) / rect.height) * 100;
          sheenRef.current.style.setProperty('--mx', `${mx.toFixed(1)}%`);
          sheenRef.current.style.setProperty('--my', `${my.toFixed(1)}%`);
        }
      }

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
      if (contextMenu || popoverOpen || windowSwitcher) return;
      const centerX = computeAnchorX(el);
      setTooltip({ id, label, subtitle, centerX });
    },
    [computeAnchorX, contextMenu, popoverOpen, windowSwitcher],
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

      if (entry.runningWindows.length >= 2 && !contextMenu && !popoverOpen) {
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

      if (!contextMenu && !popoverOpen && !windowSwitcher) {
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
    (entry: ResolvedDockAppEntry, buttonEl: HTMLElement | null) => {
      if (suppressNextClickRef.current) {
        suppressNextClickRef.current = false;
        return;
      }
      setContextMenu(null);
      setPopoverOpen(false);
      setTooltip(null);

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
      clearSwitcherCloseTimer,
      clearSwitcherOpenTimer,
      closeWindowSwitcherImmediate,
      computeAnchorX,
      onDockAction,
      windowSwitcher?.entryId,
    ],
  );

  const handleAppAuxClick = useCallback(
    (e: React.MouseEvent<HTMLButtonElement>, entry: ResolvedDockAppEntry) => {
      if (e.button !== 1) return;
      e.preventDefault();
      e.stopPropagation();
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
      setContextMenu({ entry, centerX });
    },
    [closeWindowSwitcherImmediate, computeAnchorX],
  );

  const handleAppsStripWheel = useCallback((e: React.WheelEvent<HTMLDivElement>) => {
    if (e.deltaY === 0 || e.deltaX !== 0) return;
    const el = e.currentTarget;
    if (el.scrollWidth <= el.clientWidth) return;
    el.scrollLeft += e.deltaY;
  }, []);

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

  const handleToggleIconStyle = useCallback(() => {
    onUpdateDockConfig({
      iconStyle: config.dock.iconStyle === 'squircle-color' ? 'crystal-mono' : 'squircle-color',
    });
  }, [config.dock.iconStyle, onUpdateDockConfig]);

  if (visibilityState === 'hidden') {
    return null;
  }

  const isTucked = visibilityState === 'tucked';
  const dividerClass = isLight
    ? 'w-px h-7 mx-1.5 bg-slate-900/12 shrink-0'
    : 'w-px h-7 mx-1.5 bg-white/16 shrink-0';

  const utilityBtnBase = isLight
    ? 'text-slate-700 hover:text-slate-950 bg-white/45 hover:bg-white/75 border-slate-900/10'
    : 'text-slate-200 hover:text-white bg-white/10 hover:bg-white/20 border-white/14';

  const popoverSurfaceClass = isLight
    ? 'bg-white/84 text-slate-900 border-white/80 shadow-[0_10px_28px_-6px_rgba(15,23,42,0.22)]'
    : 'bg-slate-900/86 text-slate-50 border-white/18 shadow-[0_12px_30px_-6px_rgba(0,0,0,0.58)]';

  const renderRunningIndicators = (entry: ResolvedDockAppEntry) => {
    const winCount = entry.runningWindows.length;
    if (!entry.isRunning || winCount === 0) {
      return <span aria-hidden="true" className="liquid-dock-dot mt-[2px]" style={{ width: 0, opacity: 0 }} />;
    }

    if (winCount === 1) {
      return (
        <span
          aria-hidden="true"
          className="liquid-dock-dot mt-[2px]"
          style={{
            width: entry.isActive ? 14 : 4.5,
            opacity: 1,
            backgroundColor: entry.isActive
              ? isLight
                ? '#0284C7'
                : '#38BDF8'
              : isLight
                ? 'rgba(15, 23, 42, 0.52)'
                : 'rgba(248, 250, 252, 0.72)',
            boxShadow: entry.isActive
              ? isLight
                ? '0 0 8px rgba(2, 132, 199, 0.55)'
                : '0 0 10px rgba(56, 189, 248, 0.85)'
              : 'none',
          }}
        />
      );
    }

    const dotCount = Math.min(3, winCount);
    const rawActiveIdx = entry.runningWindows.findIndex((w) => w.isActive);
    const activeDotIdx = entry.isActive
      ? rawActiveIdx >= 0
        ? Math.min(dotCount - 1, rawActiveIdx)
        : 0
      : -1;

    return (
      <span
        aria-hidden="true"
        className="mt-[2px] h-[3.5px] flex items-center justify-center gap-[2.5px]"
      >
        {Array.from({ length: dotCount }, (_, i) => {
          const isDotActive = i === activeDotIdx;
          return (
            <span
              key={i}
              className="liquid-dock-dot"
              style={{
                width: isDotActive ? 8.5 : 3.5,
                opacity: 1,
                backgroundColor: isDotActive
                  ? isLight
                    ? '#0284C7'
                    : '#38BDF8'
                  : entry.isActive
                    ? isLight
                      ? 'rgba(2, 132, 199, 0.45)'
                      : 'rgba(125, 211, 252, 0.58)'
                    : isLight
                      ? 'rgba(15, 23, 42, 0.52)'
                      : 'rgba(248, 250, 252, 0.74)',
                boxShadow: isDotActive
                  ? isLight
                    ? '0 0 7px rgba(2, 132, 199, 0.55)'
                    : '0 0 9px rgba(56, 189, 248, 0.85)'
                  : 'none',
              }}
            />
          );
        })}
      </span>
    );
  };

  const renderAppSlot = (entry: ResolvedDockAppEntry) => {
    const isDraggedSlot = dragState?.entryId === entry.id;
    const isDragSessionActive = Boolean(dragState);
    const isHovered =
      !isDragSessionActive &&
      (hoveredItemId === entry.id || windowSwitcher?.entryId === entry.id);
    const winCount = entry.runningWindows.length;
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
            aria-label={ariaText}
            onPointerDown={(e) => handleAppPointerDown(e, entry)}
            onMouseDown={(e) => {
              if (e.button === 1) {
                e.preventDefault();
              }
            }}
            onClick={(e) => handleAppClick(entry, e.currentTarget)}
            onAuxClick={(e) => handleAppAuxClick(e, entry)}
            onContextMenu={(e) => handleAppContextMenu(e, entry)}
            onPointerEnter={(e) => handleAppSlotPointerEnter(entry, subtitle, e.currentTarget)}
            onPointerLeave={() => handleAppSlotPointerLeave(entry)}
            className={`relative flex items-center justify-center rounded-[11px] outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70 ${
              isDraggedSlot ? 'cursor-grabbing' : 'cursor-pointer'
            }`}
            style={{
              width: buttonSize,
              height: buttonSize,
              transformOrigin: 'bottom center',
              willChange: magnificationAllowed || isDraggedSlot ? 'transform' : 'auto',
              touchAction: 'none',
            }}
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

            {/* Multi-Window Frosted Count Badge */}
            {winCount >= 2 && (
              <span
                aria-hidden="true"
                className={`pointer-events-none absolute -top-1 -right-1 z-30 min-w-[16px] h-[16px] px-1 rounded-full text-[10px] leading-none font-bold tabular-nums inline-flex items-center justify-center backdrop-blur-md ${
                  entry.isActive
                    ? isLight
                      ? 'bg-sky-600 text-white border border-white/85 shadow-[0_2px_7px_rgba(2,132,199,0.5)]'
                      : 'bg-sky-400 text-slate-950 border border-white/80 shadow-[0_2px_9px_rgba(56,189,248,0.65)]'
                    : isLight
                      ? 'bg-slate-900/84 text-white border border-white/75 shadow-[0_2px_6px_rgba(15,23,42,0.3)]'
                      : 'bg-slate-800/92 text-sky-100 border border-white/32 shadow-[0_2px_8px_rgba(0,0,0,0.55)]'
                }`}
              >
                {winCount}
              </span>
            )}
          </button>

          {/* Single or Multi-Dot Running Indicators */}
          {renderRunningIndicators(entry)}
        </motion.div>
      </div>
    );
  };

  return (
    <div
      ref={containerRef}
      data-theme={theme}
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
              left: `clamp(96px, ${Math.round(tooltip.centerX)}px, calc(100% - 96px))`,
              transform: 'translateX(-50%)',
            }}
          >
            <motion.div
              initial={{ opacity: 0, y: 4, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 3, scale: 0.96 }}
              transition={{ duration: 0.14, ease: [0.22, 1, 0.36, 1] }}
              className={`liquid-dock-popover flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-[11px] leading-tight whitespace-nowrap max-w-[320px] ${popoverSurfaceClass}`}
            >
              <span className="font-semibold tracking-tight">{tooltip.label}</span>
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

      {/* Interactive Multi-Window Switcher Popover (308px wide, max 248px tall inside 340px dockWindow) */}
      <AnimatePresence>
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
            className="pointer-events-auto absolute bottom-[65px] pb-[7px] z-50"
            style={{
              left: `clamp(162px, ${Math.round(windowSwitcher.anchorX)}px, calc(100% - 162px))`,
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

      {/* Right-Click Horizontal Floating Glass Context Action Bar — zero vertical clipping in 112px window */}
      <AnimatePresence>
        {contextMenu && !isTucked && (
          <div
            key={contextMenu.entry.id}
            className="pointer-events-none absolute bottom-[72px] z-40"
            style={{
              left: `clamp(176px, ${Math.round(contextMenu.centerX)}px, calc(100% - 176px))`,
              transform: 'translateX(-50%)',
            }}
          >
            <motion.div
              data-dock-context-menu="true"
              initial={{ opacity: 0, y: 6, scale: 0.95 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 5, scale: 0.95 }}
              transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
              className={`liquid-dock-popover pointer-events-auto flex items-center gap-1 px-1.5 py-1 rounded-full border text-[11.5px] whitespace-nowrap ${popoverSurfaceClass}`}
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

      {/* Dock Capsule + Right-Aligned SystemTrayPopover Anchor */}
      <div className="relative h-full flex items-end justify-center max-w-full">
        <AnimatePresence>
          {popoverOpen && !isTucked && (
            <div
              key="dock-system-tray-popover"
              className="pointer-events-none absolute bottom-[72px] right-[8px] z-50"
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
        </AnimatePresence>

        {/* Main Floating Liquid Glass Dock Capsule */}
        <motion.div
          ref={capsuleRef}
          initial={false}
          animate={
            isTucked
              ? { y: 86, opacity: 0, scale: 0.94 }
              : { y: 0, opacity: 1, scale: 1 }
          }
          transition={
            runtime.frozen || isEcoActive
              ? { duration: 0.16, ease: 'easeOut' }
              : { type: 'spring', stiffness: 380, damping: 32, mass: 0.8 }
          }
          onPointerEnter={handleDockPointerEnter}
          onPointerLeave={handleDockPointerLeave}
          onPointerMove={handleDockPointerMove}
          className={`group relative z-40 mb-[7px] px-2.5 py-[6px] flex items-center ${
            isTucked ? 'pointer-events-none' : 'pointer-events-auto'
          }`}
          style={{ borderRadius: 24, maxWidth: 'calc(100vw - 16px)' }}
        >
        {/* Optical Liquid Glass Background Surface (isolated underneath so magnified icons never clip) */}
        <div
          aria-hidden="true"
          className="absolute inset-0 pointer-events-none"
          style={{ borderRadius: 'inherit' }}
        >
          <LiquidGlassSurface
            theme={theme}
            wallpaperUrl={wallpaperUrl}
            wallpaperStyle={wallpaperStyle}
            position={dockPosition}
            monitorSize={monitorSize}
            blur={config.glassBlur}
            refraction={0}
            opacity={config.glassOpacity}
            variant="pill"
            interactive={false}
            className="w-full h-full liquid-dock-capsule"
            style={{ borderRadius: 24 }}
          >
            <span className="sr-only">Liquid Glass Dock Surface</span>
          </LiquidGlassSurface>

          {/* Cursor-tracking specular sheen across the dock capsule */}
          {!isEcoActive && (
            <div
              ref={sheenRef}
              className="liquid-glass-sheen group-hover:opacity-100"
              style={{ borderRadius: 24, zIndex: 6 }}
            />
          )}
        </div>

        {/* Interactive Foreground Row (overflow-visible for macOS cosine magnification lift) */}
        <div className="relative z-10 flex items-center gap-[3px]">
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
              onClick={() => {
                closeWindowSwitcherImmediate();
                setContextMenu(null);
                onDockAction('openStart');
              }}
              onPointerEnter={(e) =>
                showItemTooltip('dock-start', 'Windows Start', 'Mở trình khởi chạy', e.currentTarget)
              }
              onPointerLeave={() => clearItemTooltip('dock-start')}
              className="relative flex items-center justify-center rounded-[11px] outline-none cursor-pointer focus-visible:ring-2 focus-visible:ring-sky-400/70"
              style={{
                width: buttonSize,
                height: buttonSize,
                transformOrigin: 'bottom center',
                willChange: magnificationAllowed ? 'transform' : 'auto',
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
            <span className="h-[5.5px]" aria-hidden="true" />
          </div>

          <span className={dividerClass} aria-hidden="true" />

          {/* Pinned + Extra Live Running Apps (auto-shrinks + smooth wheel scroll if >26 apps) */}
          <div
            onWheel={needsAppsScroll ? handleAppsStripWheel : undefined}
            className={`flex items-center gap-[3px] min-w-0 ${
              needsAppsScroll
                ? 'overflow-x-auto overflow-y-hidden no-scrollbar [scrollbar-width:none] [&::-webkit-scrollbar]:hidden pt-5 -mt-5 px-1 -mx-1 scroll-smooth'
                : 'overflow-visible'
            }`}
            style={needsAppsScroll ? { maxWidth: availableAppsWidth } : undefined}
          >
            {displayPinnedEntries.map((entry) => renderAppSlot(entry))}

            {displayRunningEntries.length > 0 && (
              <>
                <span ref={appsDividerRef} className={dividerClass} aria-hidden="true" />
                {displayRunningEntries.map((entry) => renderAppSlot(entry))}
              </>
            )}
          </div>

          {/* Add / Pin App (+) Button */}
          <button
            type="button"
            aria-label="Ghim ứng dụng mới"
            onClick={() => {
              closeWindowSwitcherImmediate();
              setContextMenu(null);
              onPickApp();
            }}
            onPointerEnter={(e) =>
              showItemTooltip('dock-add', 'Ghim ứng dụng', 'Chọn tệp .exe hoặc .lnk', e.currentTarget)
            }
            onPointerLeave={() => clearItemTooltip('dock-add')}
            className={`ml-0.5 flex items-center justify-center w-[32px] h-[32px] rounded-[11px] border transition-all duration-150 cursor-pointer active:scale-95 shrink-0 ${utilityBtnBase}`}
          >
            <Plus className="w-4 h-4" />
          </button>

          {/* Quick Controls Cluster: Icon Style, Eco Toggle, Control Center */}
          <span className={dividerClass} aria-hidden="true" />

          <div className="flex items-center gap-1 shrink-0">
            {/* Dual-Mode Icon Style Quick Toggle (Squircle Color <-> Crystal Mono) */}
            <button
              type="button"
              aria-label="Đổi kiểu biểu tượng"
              aria-pressed={isCrystal}
              onClick={handleToggleIconStyle}
              onPointerEnter={(e) =>
                showItemTooltip(
                  'dock-icon-style',
                  isCrystal ? 'Tinted Crystal (iOS 26)' : 'Liquid Squircle Color',
                  'Nhấn để đổi phong cách icon',
                  e.currentTarget,
                )
              }
              onPointerLeave={() => clearItemTooltip('dock-icon-style')}
              className={`flex items-center justify-center w-[32px] h-[32px] rounded-[11px] border transition-all duration-150 cursor-pointer active:scale-95 ${
                isCrystal
                  ? isLight
                    ? 'bg-sky-500/16 text-sky-700 border-sky-500/35 shadow-[0_0_12px_rgba(14,165,233,0.2)]'
                    : 'bg-sky-400/20 text-sky-200 border-sky-300/35 shadow-[0_0_14px_rgba(56,189,248,0.28)]'
                  : utilityBtnBase
              }`}
            >
              <Gem className="w-3.5 h-3.5" />
            </button>

            {/* Quick Eco Mode Toggle */}
            <button
              type="button"
              aria-label="Bật tắt chế độ Siêu nhẹ Eco"
              aria-pressed={isEcoActive}
              onClick={() => {
                setContextMenu(null);
                onToggleEco();
              }}
              onPointerEnter={(e) =>
                showItemTooltip(
                  'dock-eco',
                  isEcoActive ? 'Siêu nhẹ (Eco): Đang bật' : 'Chế độ Siêu nhẹ (Eco)',
                  'Ctrl+Alt+E',
                  e.currentTarget,
                )
              }
              onPointerLeave={() => clearItemTooltip('dock-eco')}
              className={`flex items-center justify-center w-[32px] h-[32px] rounded-[11px] border transition-all duration-150 cursor-pointer active:scale-95 ${
                isEcoActive
                  ? isLight
                    ? 'bg-emerald-500/20 text-emerald-700 border-emerald-500/45 shadow-[0_0_12px_rgba(16,185,129,0.26)]'
                    : 'bg-emerald-500/24 text-emerald-300 border-emerald-400/45 shadow-[0_0_14px_rgba(52,211,153,0.34)]'
                  : utilityBtnBase
              }`}
            >
              <Leaf className="w-3.5 h-3.5" />
            </button>

            {/* System Status Pill (Wi-Fi, Bluetooth, Scrollable Volume, Battery %) */}
            <button
              type="button"
              data-dock-status-pill="true"
              aria-label="Trạng thái hệ thống & Cài đặt nhanh"
              aria-expanded={popoverOpen}
              onClick={(e) => {
                e.stopPropagation();
                closeWindowSwitcherImmediate();
                setContextMenu(null);
                setTooltip(null);
                setPopoverOpen((prev) => !prev);
              }}
              onWheel={handleStatusPillWheel}
              onPointerEnter={(e) =>
                showItemTooltip(
                  'dock-system-tray',
                  'Khay hệ thống & Cài đặt nhanh',
                  `Âm lượng ${volumePct}% (cuộn chuột ±5%)`,
                  e.currentTarget,
                )
              }
              onPointerLeave={() => clearItemTooltip('dock-system-tray')}
              className={`flex items-center gap-1.5 h-[32px] px-2.5 rounded-[11px] border transition-all duration-150 cursor-pointer active:scale-[0.98] ${
                popoverOpen
                  ? isLight
                    ? 'bg-sky-500/18 text-sky-900 border-sky-500/42 shadow-[0_0_12px_rgba(14,165,233,0.22)]'
                    : 'bg-sky-400/22 text-white border-sky-300/42 shadow-[0_0_14px_rgba(56,189,248,0.3)]'
                  : utilityBtnBase
              }`}
            >
              {/* Wi-Fi / Ethernet */}
              {effectiveSystemStatus.ethernetConnected && !effectiveSystemStatus.wifiConnected ? (
                <Cable className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
              ) : effectiveSystemStatus.wifiEnabled && effectiveSystemStatus.wifiConnected ? (
                <Wifi className="w-3.5 h-3.5 shrink-0" />
              ) : (
                <WifiOff className="w-3.5 h-3.5 opacity-45 shrink-0" />
              )}

              {/* Bluetooth */}
              <Bluetooth
                className={`w-3.5 h-3.5 shrink-0 ${
                  effectiveSystemStatus.bluetoothEnabled
                    ? effectiveSystemStatus.bluetoothConnectedCount > 0
                      ? isLight
                        ? 'text-indigo-600'
                        : 'text-sky-300'
                      : isLight
                        ? 'text-sky-600'
                        : 'text-sky-400'
                    : 'opacity-40'
                }`}
              />

              {/* Volume */}
              {isMuted || volumePct === 0 ? (
                <VolumeX className="w-3.5 h-3.5 text-rose-400 shrink-0" />
              ) : volumePct < 50 ? (
                <Volume1 className="w-3.5 h-3.5 shrink-0" />
              ) : (
                <Volume2 className="w-3.5 h-3.5 shrink-0" />
              )}

              {/* Battery % */}
              <span className="inline-flex items-center gap-0.5 pl-0.5 text-[11px] font-semibold tabular-nums shrink-0">
                {isBatteryCharging ? (
                  <BatteryCharging
                    className={`w-3.5 h-3.5 ${isLight ? 'text-emerald-600' : 'text-emerald-400'}`}
                  />
                ) : (
                  <Battery
                    className={`w-3.5 h-3.5 ${batteryPct <= 20 ? 'text-rose-400' : 'opacity-80'}`}
                  />
                )}
                <span>{batteryPct}%</span>
              </span>
            </button>

            {/* Control Center Shortcut */}
            <button
              type="button"
              aria-label="Mở Control Center"
              onClick={() => {
                closeWindowSwitcherImmediate();
                setContextMenu(null);
                setPopoverOpen(false);
                onOpenControlCenter();
              }}
              onPointerEnter={(e) =>
                showItemTooltip(
                  'dock-settings',
                  'Control Center',
                  'Tùy chỉnh Glass, Scene & Taskbar',
                  e.currentTarget,
                )
              }
              onPointerLeave={() => clearItemTooltip('dock-settings')}
              className={`flex items-center justify-center w-[32px] h-[32px] rounded-[11px] border transition-all duration-150 cursor-pointer active:scale-95 ${utilityBtnBase}`}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
        </motion.div>
      </div>
    </div>
  );
});

export default LiquidGlassDock;
