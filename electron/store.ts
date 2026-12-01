import { app } from 'electron';
import { randomUUID } from 'node:crypto';
import * as fs from 'fs';
import * as path from 'path';

export type ThemeMode = 'auto' | 'light' | 'dark';
export type ResolvedTheme = 'light' | 'dark';
export type IslandMode = 'smart' | 'edge' | 'always' | 'hidden';
export type WidgetId = 'spotify' | 'telemetry' | 'clockWeather' | 'studyFocus' | 'heroClock';
export type LayoutPreset = 'bento' | 'corners' | 'study' | 'showcase';
export type SceneId = 'showcase' | 'focus' | 'dev' | 'zen' | 'custom';
export type BuiltinSceneId = Exclude<SceneId, 'custom'>;
export type PerformanceMode = 'epic' | 'balanced' | 'ultraLight';
export type DockMode = 'smart' | 'always' | 'desktop' | 'hidden';
export type DockIconStyle = 'squircle-color' | 'crystal-mono';
export type HeroClockFont = 'liquid' | 'editorial' | 'mono';
export type TaskbarStyle = 'default' | 'clear' | 'acrylic' | 'blur';
export type PomodoroPhase = 'focus' | 'shortBreak' | 'longBreak';
export type SystemControlAction =
  | 'setBrightness'
  | 'openSettings'
  | 'openQuickSettings'
  | 'openWifi'
  | 'openBluetooth'
  | 'openSound'
  | 'openNotifications'
  | 'openTrayOverflow'
  | 'peekTaskbar';

export interface SystemStatusState {
  wifiEnabled: boolean;
  wifiConnected: boolean;
  wifiSsid: string | null;
  wifiSignal: number;
  ethernetConnected: boolean;
  bluetoothSupported: boolean;
  bluetoothEnabled: boolean;
  bluetoothConnectedCount: number;
  bluetoothDeviceName: string | null;
  audioDeviceName: string | null;
  brightness: number;
  brightnessSupported: boolean;
}

export interface IslandAutoHideState {
  obstructed: boolean;
  peeked: boolean;
}

export interface CountdownItem {
  id: string;
  title: string;
  targetDate: string;
  accent: 'sky' | 'emerald' | 'amber' | 'rose' | 'violet';
}

export interface HeroClockConfig {
  font: HeroClockFont;
  showSeconds: boolean;
  showDayProgress: boolean;
  showGreeting: boolean;
  countdowns: CountdownItem[];
}

export interface AtmosphereConfig {
  enabled: boolean;
  weatherParticles: boolean;
  ambientAurora: boolean;
  cursorRipple: boolean;
  intensity: number;
}

export interface HorizonAudioConfig {
  enabled: boolean;
  style: 'ribbon' | 'bars' | 'halo';
  opacity: number;
}

export interface DockPinnedItem {
  id: string;
  name: string;
  targetPath: string;
  args?: string;
  iconKey?: string;
  iconDataUrl?: string | null;
}

export interface DockRunningWindow {
  hwnd: string;
  pid: number;
  processName: string;
  exePath: string;
  title: string;
  isActive: boolean;
  isMinimized: boolean;
  attentionToken?: number;
  iconDataUrl?: string | null;
}

export interface DockAppsSnapshot {
  pinned: DockPinnedItem[];
  running: DockRunningWindow[];
}

export interface DockActionPayload {
  hwnd?: string;
  exePath?: string;
  args?: string;
  acknowledgeAttention?: number[];
}

export interface DockConfig {
  enabled: boolean;
  mode: DockMode;
  iconStyle: DockIconStyle;
  magnification: boolean;
  attentionBounce?: boolean;
  showRunningApps: boolean;
  showSceneSwitcher: boolean;
  groupWindows?: boolean;
  pinnedItems: DockPinnedItem[];
}

export interface TaskbarConfig {
  hybridAutoHide: boolean;
  style: TaskbarStyle;
  centerAlign: boolean;
  compactSearch: boolean;
}

export interface EcoConfig {
  performanceMode: PerformanceMode;
  pauseWhenOccluded: boolean;
  pauseOnFullscreen: boolean;
  autoEcoOnBattery: boolean;
  batteryThresholdPct: number;
  studioEnabled: boolean;
}

export interface WorkspaceRuntimeState {
  desktopOccluded: boolean;
  fullscreenActive: boolean;
  dockObstructed: boolean;
  dockPeeked: boolean;
  onBattery: boolean;
  effectivePerformanceMode: PerformanceMode;
  frozen: boolean;
  studioEnabled: boolean;
}

export interface ToastNotification {
  id: number;
  kind: 'scene' | 'eco' | 'studio' | 'taskbar' | 'info';
  title: string;
  subtitle?: string;
}

export interface MediaState {
  sourceApp: string;
  isSpotify: boolean;
  title: string;
  artist: string;
  album: string;
  status: 'Playing' | 'Paused' | 'Stopped' | 'Closed';
  positionSec: number;
  durationSec: number;
  thumbnailBase64: string | null;
  updatedAt: number;
}

export interface TelemetryState {
  cpuName: string;
  cpuCores: number;
  cpuThreads: number;
  cpuPercent: number;
  cpuClockGhz: number;
  ramUsedGb: number;
  ramTotalGb: number;
  ramPercent: number;
  gpuName: string;
  gpuPercent: number;
  gpuDecodePercent: number;
  gpuMemUsedGb: number;
  netName: string;
  netRxBps: number;
  netTxBps: number;
  batteryPercent: number;
  batteryCharging: boolean;
  batteryAcOnline: boolean;
  batteryLifeSec: number;
  timestamp: number;
}

export interface ProcessInfo {
  pid: number;
  name: string;
  cpuPercent: number;
  ramMb: number;
}

export interface AudioSpectrumState {
  bands: number[];
  peakL: number;
  peakR: number;
  volume: number;
  muted: boolean;
  mode: 'loopback' | 'peak';
}

export interface HourlyForecast {
  timeIso: string;
  tempC: number;
  weatherCode: number;
  isDay: boolean;
}

export interface WeatherState {
  cityName: string;
  country: string;
  tempC: number;
  feelsLikeC: number;
  humidity: number;
  windKmh: number;
  weatherCode: number;
  isDay: boolean;
  hourly: HourlyForecast[];
  updatedAt: number;
}

export interface CityResult {
  name: string;
  country: string;
  admin1?: string;
  lat: number;
  lon: number;
}

export interface DisplayInfo {
  id: number;
  label: string;
  isPrimary: boolean;
  bounds: { x: number; y: number; width: number; height: number };
  workArea: { x: number; y: number; width: number; height: number };
  scaleFactor: number;
}

export interface WallpaperInfo {
  url: string;
  style: 'fill' | 'fit' | 'stretch' | 'tile' | 'center';
  revision: number;
}

export interface WidgetPosition {
  x: number;
  y: number;
  visible: boolean;
}

export interface TodoItem {
  id: string;
  text: string;
  done: boolean;
  createdAt: number;
}

export interface PomodoroDurations {
  focusMin: number;
  shortBreakMin: number;
  longBreakMin: number;
}

export interface PomodoroState {
  phase: PomodoroPhase;
  running: boolean;
  remainingSec: number;
  totalSec: number;
  completedToday: number;
  completedDate: string;
  activeTaskId: string | null;
}

export interface AppConfig {
  themeMode: ThemeMode;
  islandMode: IslandMode;
  glassBlur: number;
  glassRefraction: number;
  glassOpacity: number;
  layoutLocked: boolean;
  activeDisplayId: number | null;
  autostart: boolean;
  city: { name: string; country: string; lat: number; lon: number };
  layoutsByDisplay: Record<string, Record<WidgetId, WidgetPosition>>;
  todos: TodoItem[];
  pomodoroDurations: PomodoroDurations;
  activeScene: SceneId;
  heroClock: HeroClockConfig;
  atmosphere: AtmosphereConfig;
  horizonAudio: HorizonAudioConfig;
  dock: DockConfig;
  taskbar: TaskbarConfig;
  eco: EcoConfig;
}

export interface InitialStatePayload {
  config: AppConfig;
  displays: DisplayInfo[];
  activeDisplay: DisplayInfo;
  wallpaper: WallpaperInfo | null;
  media: MediaState | null;
  telemetry: TelemetryState | null;
  audio: AudioSpectrumState | null;
  weather: WeatherState | null;
  pomodoro: PomodoroState;
  islandAutoHide: IslandAutoHideState;
  runtime: WorkspaceRuntimeState;
  dockApps: DockAppsSnapshot;
  systemStatus?: SystemStatusState | null;
}

export interface LiquidAPI {
  getInitialState(): Promise<InitialStatePayload>;
  onMedia(cb: (data: MediaState) => void): () => void;
  onTelemetry(cb: (data: TelemetryState) => void): () => void;
  onAudioSpectrum(cb: (data: AudioSpectrumState) => void): () => void;
  onProcesses(cb: (data: ProcessInfo[]) => void): () => void;
  onConfig(cb: (config: AppConfig) => void): () => void;
  onDisplays(cb: (payload: { displays: DisplayInfo[]; activeDisplay: DisplayInfo }) => void): () => void;
  onWallpaper(cb: (wallpaper: WallpaperInfo) => void): () => void;
  onWeather(cb: (weather: WeatherState | null) => void): () => void;
  onPomodoro(cb: (state: PomodoroState) => void): () => void;
  onIslandAutoHide(cb: (state: IslandAutoHideState) => void): () => void;
  onRuntime(cb: (state: WorkspaceRuntimeState) => void): () => void;
  onDockApps(cb: (data: DockAppsSnapshot) => void): () => void;
  onSystemStatus?: (cb: (status: SystemStatusState) => void) => () => void;
  onToast(cb: (toast: ToastNotification) => void): () => void;
  onOpenSettings(cb: () => void): () => void;
  mediaAction(action: 'playPause' | 'next' | 'prev' | 'seek', positionSec?: number): void;
  setVolume(level?: number, mute?: boolean): void;
  requestProcesses(): void;
  setIgnoreMouse(windowKind: 'desktop' | 'island' | 'dock', ignore: boolean): void;
  setFocusable?: (windowKind: 'desktop' | 'island' | 'dock', focusable: boolean) => void;
  setIslandExpanded(expanded: boolean): void;
  setDockPopoverOpen?: (open: boolean) => void;
  updateConfig(patch: Partial<AppConfig>): Promise<AppConfig>;
  updateWidgetPosition(displayKey: string, widgetId: WidgetId, pos: Partial<WidgetPosition>): Promise<AppConfig>;
  resetLayout(preset?: LayoutPreset): Promise<AppConfig>;
  applyScene(scene: Exclude<SceneId, 'custom'>): Promise<AppConfig>;
  dockAction(
    action: 'activate' | 'focus' | 'launch' | 'close' | 'openStart',
    payload?: DockActionPayload
  ): void;
  pickDockApp(): Promise<DockPinnedItem | null>;
  requestDockApps(): void;
  systemControl?: (action: SystemControlAction, value?: number) => void;
  requestSystemStatus?: () => void;
  restoreTaskbar(): Promise<void>;
  toggleStudio(): Promise<boolean>;
  toggleEco(): Promise<PerformanceMode>;
  switchMonitor(displayId: number): Promise<void>;
  searchCity(query: string): Promise<CityResult[]>;
  selectCity(city: { name: string; country: string; lat: number; lon: number }): Promise<void>;
  refreshWeather(): Promise<void>;
  updatePomodoro(state: PomodoroState): void;
  openSpotify(): void;
  openExternal(url: string): void;
}

export interface ScenePresetDefinition {
  id: BuiltinSceneId;
  name: string;
  labelVi: string;
  layoutPreset: LayoutPreset;
  widgets: Record<WidgetId, boolean>;
  atmosphere: Pick<
    AtmosphereConfig,
    'enabled' | 'weatherParticles' | 'ambientAurora' | 'cursorRipple'
  >;
  horizonAudio: {
    enabled: boolean;
    style?: HorizonAudioConfig['style'];
  };
  dockMode?: DockMode;
}

export const SCENE_PRESETS: Record<BuiltinSceneId, ScenePresetDefinition> = {
  showcase: {
    id: 'showcase',
    name: 'Showcase',
    labelVi: 'Trưng bày',
    layoutPreset: 'showcase',
    widgets: {
      heroClock: true,
      spotify: true,
      telemetry: true,
      clockWeather: true,
      studyFocus: true,
    },
    atmosphere: {
      enabled: true,
      weatherParticles: true,
      ambientAurora: true,
      cursorRipple: true,
    },
    horizonAudio: {
      enabled: true,
      style: 'ribbon',
    },
    dockMode: 'smart',
  },
  focus: {
    id: 'focus',
    name: 'Focus',
    labelVi: 'Tập trung',
    layoutPreset: 'showcase',
    widgets: {
      heroClock: true,
      spotify: true,
      telemetry: false,
      clockWeather: false,
      studyFocus: true,
    },
    atmosphere: {
      enabled: true,
      weatherParticles: false,
      ambientAurora: true,
      cursorRipple: false,
    },
    horizonAudio: {
      enabled: false,
    },
    dockMode: 'smart',
  },
  dev: {
    id: 'dev',
    name: 'Dev',
    labelVi: 'Lập trình',
    layoutPreset: 'bento',
    widgets: {
      heroClock: false,
      spotify: true,
      telemetry: true,
      clockWeather: true,
      studyFocus: true,
    },
    atmosphere: {
      enabled: false,
      weatherParticles: false,
      ambientAurora: false,
      cursorRipple: false,
    },
    horizonAudio: {
      enabled: false,
    },
    dockMode: 'smart',
  },
  zen: {
    id: 'zen',
    name: 'Zen',
    labelVi: 'Tối giản',
    layoutPreset: 'showcase',
    widgets: {
      heroClock: true,
      spotify: false,
      telemetry: false,
      clockWeather: false,
      studyFocus: false,
    },
    atmosphere: {
      enabled: true,
      weatherParticles: true,
      ambientAurora: true,
      cursorRipple: true,
    },
    horizonAudio: {
      enabled: true,
      style: 'halo',
    },
    dockMode: 'desktop',
  },
};

export const WIDGET_DIMENSIONS: Record<WidgetId, { width: number; height: number }> = {
  spotify: { width: 348, height: 224 },
  telemetry: { width: 348, height: 262 },
  clockWeather: { width: 348, height: 224 },
  studyFocus: { width: 348, height: 262 },
  heroClock: { width: 500, height: 192 },
};

export const WIDGET_IDS: WidgetId[] = [
  'spotify',
  'telemetry',
  'clockWeather',
  'studyFocus',
  'heroClock',
];

const LEGACY_WIDGET_IDS: Exclude<WidgetId, 'heroClock'>[] = [
  'spotify',
  'telemetry',
  'clockWeather',
  'studyFocus',
];

export function getDisplayUiScale(width: number, height: number): number {
  const safeW = Math.max(800, Math.round(width));
  const safeH = Math.max(600, Math.round(height));
  const raw = Math.min(safeW / 1660, safeH / 940);
  if (raw >= 0.96) return 1;
  return Math.round(Math.max(0.74, Math.min(1, raw)) * 100) / 100;
}

export function getScaledWidgetDimensions(
  id: WidgetId,
  scale: number
): { width: number; height: number } {
  const base = WIDGET_DIMENSIONS[id];
  const s = Number.isFinite(scale) && scale > 0 ? scale : 1;
  return {
    width: Math.round(base.width * s),
    height: Math.round(base.height * s),
  };
}

const DEFAULT_DURATIONS: PomodoroDurations = {
  focusMin: 25,
  shortBreakMin: 5,
  longBreakMin: 15,
};

const DEFAULT_CITY = {
  name: 'Ho Chi Minh City',
  country: 'Vietnam',
  lat: 10.8231,
  lon: 106.6297,
};

export function getLocalDateString(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function addLocalDays(base: Date, days: number): string {
  return getLocalDateString(new Date(base.getFullYear(), base.getMonth(), base.getDate() + days));
}

export function createDefaultCountdowns(now: Date = new Date()): CountdownItem[] {
  return [
    {
      id: 'cd-finals',
      title: 'Thi cuối kỳ HCMUS',
      targetDate: addLocalDays(now, 21),
      accent: 'sky',
    },
    {
      id: 'cd-project',
      title: 'Bảo vệ đồ án AI',
      targetDate: addLocalDays(now, 45),
      accent: 'violet',
    },
  ];
}

function clamp(value: number, min: number, max: number): number {
  if (max < min) return min;
  return Math.max(min, Math.min(max, value));
}

function snapCoord(value: number, step = 16): number {
  return Math.round(value / step) * step || 0;
}

function clampWidget(
  id: WidgetId,
  x: number,
  y: number,
  workWidth: number,
  workHeight: number,
  visible = true
): WidgetPosition {
  const scale = getDisplayUiScale(workWidth, workHeight);
  const dim = getScaledWidgetDimensions(id, scale);
  const pad = 16;
  return {
    x: Math.round(clamp(x, pad, Math.max(pad, workWidth - dim.width - pad))),
    y: Math.round(clamp(y, pad, Math.max(pad, workHeight - dim.height - pad))),
    visible,
  };
}

/**
 * Computes balanced, symmetric non-overlapping default widget layouts tailored for both
 * 27" monitors (1920x1080) and compact 14" laptop displays (1280x800 / 1280x752).
 */
export function computeDefaultLayout(
  workWidth: number,
  workHeight: number,
  preset: LayoutPreset = 'showcase'
): Record<WidgetId, WidgetPosition> {
  const safeW = Math.max(800, Math.round(workWidth));
  const safeH = Math.max(600, Math.round(workHeight));
  const scale = getDisplayUiScale(safeW, safeH);

  const spotifySize = getScaledWidgetDimensions('spotify', scale);
  const telemetrySize = getScaledWidgetDimensions('telemetry', scale);
  const clockSize = getScaledWidgetDimensions('clockWeather', scale);
  const studySize = getScaledWidgetDimensions('studyFocus', scale);
  const heroSize = getScaledWidgetDimensions('heroClock', scale);

  const sideMargin =
    safeW >= 1600 ? 80 : Math.max(32, snapCoord(Math.round(safeW * 0.05), 16));
  let leftColX = safeW >= 1600 ? 112 : sideMargin;
  let rightColX = Math.round(safeW - clockSize.width - leftColX);

  if (rightColX < leftColX + spotifySize.width + 24) {
    leftColX = 16;
    rightColX = Math.max(
      leftColX + spotifySize.width + 24,
      Math.round(safeW - clockSize.width - leftColX)
    );
  }

  const gap = Math.max(14, Math.round(24 * scale));
  const topY = snapCoord(Math.max(56, Math.round(safeH * 0.088)), 16);
  const row2Y = snapCoord(topY + spotifySize.height + gap, 16);
  const heroCenterX = Math.round((safeW - heroSize.width) / 2);
  const heroTopY = Math.round(64 + 8 * scale);

  let raw: Record<WidgetId, WidgetPosition>;

  if (preset === 'showcase') {
    const showcaseSideMargin =
      safeW >= 1600 ? 80 : Math.max(24, snapCoord(Math.round(safeW * 0.032), 16));
    let wingLeftX = safeW >= 1600 ? 96 : showcaseSideMargin;
    let wingRightX = Math.round(safeW - clockSize.width - wingLeftX);

    if (wingLeftX + spotifySize.width + 16 > heroCenterX) {
      wingLeftX = 16;
      wingRightX = Math.round(safeW - clockSize.width - wingLeftX);
    }

    const showcaseHeroTopY = safeH <= 840 ? 52 : heroTopY;
    const bottomSafe = safeH <= 840 ? Math.round(88 * scale) : Math.round(96 * scale);
    const wingGap = Math.max(14, Math.round(22 * scale));
    const leftStackH = spotifySize.height + wingGap + telemetrySize.height;
    const rightStackH = clockSize.height + wingGap + studySize.height;
    const maxStackH = Math.max(leftStackH, rightStackH);
    const maxWingTopY = Math.max(16, safeH - bottomSafe - maxStackH);
    const desiredWingTopY = snapCoord(Math.max(88, Math.round(safeH * 0.16)), 16);
    let wingTopY = Math.min(desiredWingTopY, maxWingTopY);

    const horizontalCollision =
      wingLeftX + spotifySize.width + 8 > heroCenterX ||
      heroCenterX + heroSize.width + 8 > wingRightX;
    if (horizontalCollision) {
      const collisionMaxTopY = Math.max(16, safeH - 16 - maxStackH);
      wingTopY = Math.min(collisionMaxTopY, showcaseHeroTopY + heroSize.height + wingGap);
    }

    const effectiveBottomSafe = horizontalCollision ? 16 : bottomSafe;
    const wingRow2Y = Math.min(
      safeH - effectiveBottomSafe - Math.max(telemetrySize.height, studySize.height),
      snapCoord(wingTopY + spotifySize.height + wingGap, 16)
    );

    raw = {
      heroClock: { x: heroCenterX, y: showcaseHeroTopY, visible: true },
      spotify: { x: wingLeftX, y: wingTopY, visible: true },
      telemetry: { x: wingLeftX, y: wingRow2Y, visible: true },
      clockWeather: { x: wingRightX, y: wingTopY, visible: true },
      studyFocus: { x: wingRightX, y: wingRow2Y, visible: true },
    };
  } else if (preset === 'corners') {
    let cornerTopY = snapCoord(Math.max(48, Math.round(safeH * 0.075)), 16);
    if (leftColX + telemetrySize.width + 8 > heroCenterX) {
      cornerTopY = heroTopY + heroSize.height + gap;
    }
    const bottomMargin = Math.max(24, Math.round(48 * scale));
    const spotifyBottomY = safeH - spotifySize.height - bottomMargin;
    const studyBottomY = safeH - studySize.height - bottomMargin;
    raw = {
      telemetry: { x: leftColX, y: cornerTopY, visible: true },
      spotify: { x: leftColX, y: spotifyBottomY, visible: true },
      clockWeather: { x: rightColX, y: cornerTopY, visible: true },
      studyFocus: { x: rightColX, y: studyBottomY, visible: true },
      heroClock: { x: heroCenterX, y: heroTopY, visible: true },
    };
  } else if (preset === 'study') {
    const midRightX = Math.max(
      leftColX,
      snapCoord(rightColX - spotifySize.width - gap, 16)
    );
    const studyHeroX = Math.max(16, Math.round((midRightX - heroSize.width) / 2));
    raw = {
      spotify: { x: midRightX, y: topY, visible: true },
      telemetry: { x: midRightX, y: row2Y, visible: true },
      clockWeather: { x: rightColX, y: topY, visible: true },
      studyFocus: { x: rightColX, y: row2Y, visible: true },
      heroClock: { x: studyHeroX, y: heroTopY, visible: true },
    };
  } else {
    const bentoTopY =
      leftColX + spotifySize.width + 8 > heroCenterX
        ? heroTopY + heroSize.height + gap
        : topY;
    const bentoRow2Y =
      bentoTopY === topY
        ? row2Y
        : snapCoord(bentoTopY + spotifySize.height + gap, 16);
    raw = {
      spotify: { x: leftColX, y: bentoTopY, visible: true },
      telemetry: { x: leftColX, y: bentoRow2Y, visible: true },
      clockWeather: { x: rightColX, y: bentoTopY, visible: true },
      studyFocus: { x: rightColX, y: bentoRow2Y, visible: true },
      heroClock: { x: heroCenterX, y: heroTopY, visible: true },
    };
  }

  const result = {} as Record<WidgetId, WidgetPosition>;
  for (const id of WIDGET_IDS) {
    result[id] = clampWidget(id, raw[id].x, raw[id].y, safeW, safeH, raw[id].visible);
  }
  return result;
}

export function createDefaultConfig(): AppConfig {
  return {
    themeMode: 'auto',
    islandMode: 'smart',
    glassBlur: 20,
    glassRefraction: 12,
    glassOpacity: 0.34,
    layoutLocked: false,
    activeDisplayId: null,
    autostart: false,
    city: { ...DEFAULT_CITY },
    layoutsByDisplay: {},
    todos: [],
    pomodoroDurations: { ...DEFAULT_DURATIONS },
    activeScene: 'showcase',
    heroClock: {
      font: 'liquid',
      showSeconds: false,
      showDayProgress: true,
      showGreeting: true,
      countdowns: createDefaultCountdowns(),
    },
    atmosphere: {
      enabled: true,
      weatherParticles: true,
      ambientAurora: true,
      cursorRipple: true,
      intensity: 0.72,
    },
    horizonAudio: {
      enabled: true,
      style: 'ribbon',
      opacity: 0.78,
    },
    dock: {
      enabled: true,
      mode: 'smart',
      iconStyle: 'squircle-color',
      magnification: true,
      attentionBounce: true,
      showRunningApps: true,
      showSceneSwitcher: false,
      groupWindows: true,
      pinnedItems: [],
    },
    taskbar: {
      hybridAutoHide: false,
      style: 'default',
      centerAlign: false,
      compactSearch: false,
    },
    eco: {
      performanceMode: 'balanced',
      pauseWhenOccluded: true,
      pauseOnFullscreen: true,
      autoEcoOnBattery: true,
      batteryThresholdPct: 30,
      studioEnabled: true,
    },
  };
}

export function createInitialRuntimeState(eco?: EcoConfig): WorkspaceRuntimeState {
  const mode = eco?.performanceMode ?? 'balanced';
  const studioEnabled = eco?.studioEnabled ?? true;
  return {
    desktopOccluded: false,
    fullscreenActive: false,
    dockObstructed: false,
    dockPeeked: false,
    onBattery: false,
    effectivePerformanceMode: studioEnabled ? mode : 'ultraLight',
    frozen: !studioEnabled,
    studioEnabled,
  };
}

export function createEmptyDockAppsSnapshot(): DockAppsSnapshot {
  return {
    pinned: [],
    running: [],
  };
}

export function createInitialPomodoroState(durations: PomodoroDurations): PomodoroState {
  const totalSec = Math.max(60, Math.round(durations.focusMin * 60));
  return {
    phase: 'focus',
    running: false,
    remainingSec: totalSec,
    totalSec,
    completedToday: 0,
    completedDate: getLocalDateString(),
    activeTaskId: null,
  };
}

function writeJsonAtomic(filePath: string, payload: unknown): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const json = JSON.stringify(payload, null, 2);
  const tmpPath = `${filePath}.${randomUUID()}.tmp`;
  const fd = fs.openSync(tmpPath, 'wx');

  try {
    try {
      fs.writeFileSync(fd, json, 'utf8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmpPath, filePath);
  } catch (error) {
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup error
    }
    throw error;
  }
}

function isValidThemeMode(val: unknown): val is ThemeMode {
  return val === 'auto' || val === 'light' || val === 'dark';
}

function isValidIslandMode(val: unknown): val is IslandMode {
  return val === 'smart' || val === 'edge' || val === 'always' || val === 'hidden';
}

function isValidSceneId(val: unknown): val is SceneId {
  return val === 'showcase' || val === 'focus' || val === 'dev' || val === 'zen' || val === 'custom';
}

function isValidPerformanceMode(val: unknown): val is PerformanceMode {
  return val === 'epic' || val === 'balanced' || val === 'ultraLight';
}

function isValidDockMode(val: unknown): val is DockMode {
  return val === 'smart' || val === 'always' || val === 'desktop' || val === 'hidden';
}

function isValidDockIconStyle(val: unknown): val is DockIconStyle {
  return val === 'squircle-color' || val === 'crystal-mono';
}

function isValidHeroClockFont(val: unknown): val is HeroClockFont {
  return val === 'liquid' || val === 'editorial' || val === 'mono';
}

function isValidTaskbarStyle(val: unknown): val is TaskbarStyle {
  return val === 'default' || val === 'clear' || val === 'acrylic' || val === 'blur';
}

function isValidHorizonAudioStyle(val: unknown): val is HorizonAudioConfig['style'] {
  return val === 'ribbon' || val === 'bars' || val === 'halo';
}

function isValidCountdownAccent(val: unknown): val is CountdownItem['accent'] {
  return val === 'sky' || val === 'emerald' || val === 'amber' || val === 'rose' || val === 'violet';
}

function sanitizeTodos(raw: unknown): TodoItem[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is TodoItem => {
      return (
        typeof item === 'object' &&
        item !== null &&
        typeof (item as TodoItem).id === 'string' &&
        typeof (item as TodoItem).text === 'string' &&
        typeof (item as TodoItem).done === 'boolean' &&
        typeof (item as TodoItem).createdAt === 'number'
      );
    })
    .slice(0, 100);
}

function sanitizeCountdowns(raw: unknown, fallback: CountdownItem[]): CountdownItem[] {
  if (!Array.isArray(raw)) return fallback;
  const cleaned: CountdownItem[] = [];
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) continue;
    const c = item as Partial<CountdownItem>;
    if (typeof c.id !== 'string' || !c.id.trim()) continue;
    if (typeof c.title !== 'string' || !c.title.trim()) continue;
    if (typeof c.targetDate !== 'string' || !c.targetDate.trim()) continue;
    cleaned.push({
      id: c.id.slice(0, 64),
      title: c.title.trim().slice(0, 80),
      targetDate: c.targetDate.trim().slice(0, 32),
      accent: isValidCountdownAccent(c.accent) ? c.accent : 'sky',
    });
    if (cleaned.length >= 10) break;
  }
  return cleaned;
}

function sanitizeDockPinnedItems(raw: unknown): DockPinnedItem[] {
  if (!Array.isArray(raw)) return [];
  const cleaned: DockPinnedItem[] = [];
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) continue;
    const p = item as Partial<DockPinnedItem>;
    if (typeof p.id !== 'string' || !p.id.trim()) continue;
    if (typeof p.name !== 'string' || !p.name.trim()) continue;
    if (typeof p.targetPath !== 'string' || !p.targetPath.trim()) continue;
    cleaned.push({
      id: p.id.slice(0, 80),
      name: p.name.trim().slice(0, 80),
      targetPath: p.targetPath.trim(),
      args: typeof p.args === 'string' ? p.args : undefined,
      iconKey: typeof p.iconKey === 'string' ? p.iconKey : undefined,
      iconDataUrl:
        typeof p.iconDataUrl === 'string' || p.iconDataUrl === null ? p.iconDataUrl : undefined,
    });
    if (cleaned.length >= 48) break;
  }
  return cleaned;
}

function sanitizeHeroClock(raw: unknown, fallback: HeroClockConfig): HeroClockConfig {
  if (typeof raw !== 'object' || raw === null) return { ...fallback, countdowns: [...fallback.countdowns] };
  const obj = raw as Partial<HeroClockConfig>;
  return {
    font: isValidHeroClockFont(obj.font) ? obj.font : fallback.font,
    showSeconds: typeof obj.showSeconds === 'boolean' ? obj.showSeconds : fallback.showSeconds,
    showDayProgress:
      typeof obj.showDayProgress === 'boolean' ? obj.showDayProgress : fallback.showDayProgress,
    showGreeting: typeof obj.showGreeting === 'boolean' ? obj.showGreeting : fallback.showGreeting,
    countdowns:
      obj.countdowns !== undefined
        ? sanitizeCountdowns(obj.countdowns, fallback.countdowns)
        : [...fallback.countdowns],
  };
}

function sanitizeAtmosphere(raw: unknown, fallback: AtmosphereConfig): AtmosphereConfig {
  if (typeof raw !== 'object' || raw === null) return { ...fallback };
  const obj = raw as Partial<AtmosphereConfig>;
  return {
    enabled: typeof obj.enabled === 'boolean' ? obj.enabled : fallback.enabled,
    weatherParticles:
      typeof obj.weatherParticles === 'boolean' ? obj.weatherParticles : fallback.weatherParticles,
    ambientAurora:
      typeof obj.ambientAurora === 'boolean' ? obj.ambientAurora : fallback.ambientAurora,
    cursorRipple:
      typeof obj.cursorRipple === 'boolean' ? obj.cursorRipple : fallback.cursorRipple,
    intensity:
      typeof obj.intensity === 'number' && Number.isFinite(obj.intensity)
        ? Math.round(clamp(obj.intensity, 0.1, 1) * 100) / 100
        : fallback.intensity,
  };
}

function sanitizeHorizonAudio(raw: unknown, fallback: HorizonAudioConfig): HorizonAudioConfig {
  if (typeof raw !== 'object' || raw === null) return { ...fallback };
  const obj = raw as Partial<HorizonAudioConfig>;
  return {
    enabled: typeof obj.enabled === 'boolean' ? obj.enabled : fallback.enabled,
    style: isValidHorizonAudioStyle(obj.style) ? obj.style : fallback.style,
    opacity:
      typeof obj.opacity === 'number' && Number.isFinite(obj.opacity)
        ? Math.round(clamp(obj.opacity, 0.1, 1) * 100) / 100
        : fallback.opacity,
  };
}

function sanitizeDock(raw: unknown, fallback: DockConfig): DockConfig {
  if (typeof raw !== 'object' || raw === null) {
    return {
      ...fallback,
      groupWindows: fallback.groupWindows !== false,
      pinnedItems: [...fallback.pinnedItems],
    };
  }
  const obj = raw as Partial<DockConfig>;
  return {
    enabled: typeof obj.enabled === 'boolean' ? obj.enabled : fallback.enabled,
    mode: isValidDockMode(obj.mode) ? obj.mode : fallback.mode,
    iconStyle: isValidDockIconStyle(obj.iconStyle) ? obj.iconStyle : fallback.iconStyle,
    magnification:
      typeof obj.magnification === 'boolean' ? obj.magnification : fallback.magnification,
    attentionBounce:
      typeof obj.attentionBounce === 'boolean' ? obj.attentionBounce : fallback.attentionBounce !== false,
    showRunningApps:
      typeof obj.showRunningApps === 'boolean' ? obj.showRunningApps : fallback.showRunningApps,
    showSceneSwitcher:
      typeof obj.showSceneSwitcher === 'boolean'
        ? obj.showSceneSwitcher
        : fallback.showSceneSwitcher,
    groupWindows:
      typeof obj.groupWindows === 'boolean'
        ? obj.groupWindows
        : fallback.groupWindows !== false,
    pinnedItems:
      obj.pinnedItems !== undefined
        ? sanitizeDockPinnedItems(obj.pinnedItems)
        : [...fallback.pinnedItems],
  };
}

function sanitizeTaskbar(raw: unknown, fallback: TaskbarConfig): TaskbarConfig {
  if (typeof raw !== 'object' || raw === null) return { ...fallback };
  const obj = raw as Partial<TaskbarConfig>;
  return {
    hybridAutoHide:
      typeof obj.hybridAutoHide === 'boolean' ? obj.hybridAutoHide : fallback.hybridAutoHide,
    style: isValidTaskbarStyle(obj.style) ? obj.style : fallback.style,
    centerAlign: typeof obj.centerAlign === 'boolean' ? obj.centerAlign : fallback.centerAlign,
    compactSearch:
      typeof obj.compactSearch === 'boolean' ? obj.compactSearch : fallback.compactSearch,
  };
}

function sanitizeEco(raw: unknown, fallback: EcoConfig): EcoConfig {
  if (typeof raw !== 'object' || raw === null) return { ...fallback };
  const obj = raw as Partial<EcoConfig>;
  return {
    performanceMode: isValidPerformanceMode(obj.performanceMode)
      ? obj.performanceMode
      : fallback.performanceMode,
    pauseWhenOccluded:
      typeof obj.pauseWhenOccluded === 'boolean'
        ? obj.pauseWhenOccluded
        : fallback.pauseWhenOccluded,
    pauseOnFullscreen:
      typeof obj.pauseOnFullscreen === 'boolean'
        ? obj.pauseOnFullscreen
        : fallback.pauseOnFullscreen,
    autoEcoOnBattery:
      typeof obj.autoEcoOnBattery === 'boolean' ? obj.autoEcoOnBattery : fallback.autoEcoOnBattery,
    batteryThresholdPct:
      typeof obj.batteryThresholdPct === 'number' && Number.isFinite(obj.batteryThresholdPct)
        ? Math.round(clamp(obj.batteryThresholdPct, 10, 80))
        : fallback.batteryThresholdPct,
    studioEnabled:
      typeof obj.studioEnabled === 'boolean' ? obj.studioEnabled : fallback.studioEnabled,
  };
}

function isValidWidgetPos(pos: unknown): pos is WidgetPosition {
  if (typeof pos !== 'object' || pos === null) return false;
  const p = pos as Partial<WidgetPosition>;
  return (
    typeof p.x === 'number' &&
    Number.isFinite(p.x) &&
    typeof p.y === 'number' &&
    Number.isFinite(p.y) &&
    typeof p.visible === 'boolean'
  );
}

function sanitizeLayouts(
  raw: unknown
): Record<string, Record<WidgetId, WidgetPosition>> {
  if (typeof raw !== 'object' || raw === null) return {};
  const result: Record<string, Record<WidgetId, WidgetPosition>> = {};

  for (const [displayKey, entry] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof entry !== 'object' || entry === null) continue;
    const obj = entry as Record<string, unknown>;
    const legacyValid = LEGACY_WIDGET_IDS.every((id) => isValidWidgetPos(obj[id]));
    if (!legacyValid) continue;

    const heroPos: WidgetPosition = isValidWidgetPos(obj.heroClock)
      ? { x: obj.heroClock.x, y: obj.heroClock.y, visible: obj.heroClock.visible }
      : { x: -1, y: -1, visible: true };

    result[displayKey] = {
      spotify: { ...(obj.spotify as WidgetPosition) },
      telemetry: { ...(obj.telemetry as WidgetPosition) },
      clockWeather: { ...(obj.clockWeather as WidgetPosition) },
      studyFocus: { ...(obj.studyFocus as WidgetPosition) },
      heroClock: heroPos,
    };
  }
  return result;
}

export class ConfigStore {
  private readonly userDataDir: string;
  private readonly configPath: string;
  private readonly pomodoroPath: string;
  private config: AppConfig;
  private pomodoro: PomodoroState;

  constructor() {
    this.userDataDir = app.getPath('userData');
    this.configPath = path.join(this.userDataDir, 'config.json');
    this.pomodoroPath = path.join(this.userDataDir, 'pomodoro.json');
    this.migrateFromStudyManagerIfNeeded();
    this.config = this.loadConfigFromDisk();
    this.pomodoro = this.loadPomodoroFromDisk();
  }

  /**
   * Performs a one-time, strictly read-only migration from legacy Liquid Study Manager v1
   * (%APPDATA%\liquid-study-manager) when liquid-desktop-studio has no config.json yet.
   * Seeds todos, city, pomodoroDurations, themeMode, glass optics, and pomodoro state
   * without touching or modifying the original StudyManager files.
   */
  migrateFromStudyManagerIfNeeded(): boolean {
    try {
      if (fs.existsSync(this.configPath)) {
        return false;
      }

      let appDataDir: string;
      try {
        appDataDir = app.getPath('appData');
      } catch {
        appDataDir = path.dirname(this.userDataDir);
      }

      const legacyDir = path.join(appDataDir, 'liquid-study-manager');
      const legacyConfigPath = path.join(legacyDir, 'config.json');
      const legacyPomodoroPath = path.join(legacyDir, 'pomodoro.json');

      const hasLegacyConfig = fs.existsSync(legacyConfigPath);
      const hasLegacyPomodoro = fs.existsSync(legacyPomodoroPath);
      if (!hasLegacyConfig && !hasLegacyPomodoro) {
        return false;
      }

      if (hasLegacyConfig) {
        try {
          const rawText = fs.readFileSync(legacyConfigPath, 'utf8');
          const parsed = JSON.parse(rawText) as Partial<AppConfig>;
          const defaults = createDefaultConfig();

          const seededCity =
            parsed.city &&
            typeof parsed.city.name === 'string' &&
            typeof parsed.city.country === 'string' &&
            typeof parsed.city.lat === 'number' &&
            Number.isFinite(parsed.city.lat) &&
            typeof parsed.city.lon === 'number' &&
            Number.isFinite(parsed.city.lon)
              ? { ...parsed.city }
              : defaults.city;

          const seededDurations: PomodoroDurations = {
            focusMin:
              typeof parsed.pomodoroDurations?.focusMin === 'number' &&
              Number.isFinite(parsed.pomodoroDurations.focusMin)
                ? clamp(parsed.pomodoroDurations.focusMin, 1, 120)
                : defaults.pomodoroDurations.focusMin,
            shortBreakMin:
              typeof parsed.pomodoroDurations?.shortBreakMin === 'number' &&
              Number.isFinite(parsed.pomodoroDurations.shortBreakMin)
                ? clamp(parsed.pomodoroDurations.shortBreakMin, 1, 60)
                : defaults.pomodoroDurations.shortBreakMin,
            longBreakMin:
              typeof parsed.pomodoroDurations?.longBreakMin === 'number' &&
              Number.isFinite(parsed.pomodoroDurations.longBreakMin)
                ? clamp(parsed.pomodoroDurations.longBreakMin, 1, 90)
                : defaults.pomodoroDurations.longBreakMin,
          };

          const migratedConfig: AppConfig = {
            ...defaults,
            themeMode: isValidThemeMode(parsed.themeMode) ? parsed.themeMode : defaults.themeMode,
            glassBlur:
              typeof parsed.glassBlur === 'number' && Number.isFinite(parsed.glassBlur)
                ? clamp(parsed.glassBlur, 8, 36)
                : defaults.glassBlur,
            glassRefraction:
              typeof parsed.glassRefraction === 'number' && Number.isFinite(parsed.glassRefraction)
                ? clamp(parsed.glassRefraction, 0, 24)
                : defaults.glassRefraction,
            glassOpacity:
              typeof parsed.glassOpacity === 'number' && Number.isFinite(parsed.glassOpacity)
                ? clamp(parsed.glassOpacity, 0.15, 0.75)
                : defaults.glassOpacity,
            city: seededCity,
            todos: sanitizeTodos(parsed.todos),
            pomodoroDurations: seededDurations,
          };

          writeJsonAtomic(this.configPath, migratedConfig);
        } catch {
          // Ignore malformed legacy config and fall back to fresh defaults
        }
      }

      if (hasLegacyPomodoro && !fs.existsSync(this.pomodoroPath)) {
        try {
          const rawPomodoro = fs.readFileSync(legacyPomodoroPath, 'utf8');
          const parsedPomodoro = JSON.parse(rawPomodoro) as Partial<PomodoroState>;
          if (typeof parsedPomodoro === 'object' && parsedPomodoro !== null) {
            writeJsonAtomic(this.pomodoroPath, {
              ...parsedPomodoro,
              running: false,
            });
          }
        } catch {
          // Ignore malformed legacy pomodoro state
        }
      }

      return true;
    } catch {
      return false;
    }
  }

  private loadConfigFromDisk(): AppConfig {
    const defaults = createDefaultConfig();
    try {
      if (!fs.existsSync(this.configPath)) {
        return defaults;
      }
      const rawText = fs.readFileSync(this.configPath, 'utf8');
      const parsed = JSON.parse(rawText) as Partial<AppConfig>;

      const city =
        parsed.city &&
        typeof parsed.city.name === 'string' &&
        typeof parsed.city.country === 'string' &&
        typeof parsed.city.lat === 'number' &&
        Number.isFinite(parsed.city.lat) &&
        typeof parsed.city.lon === 'number' &&
        Number.isFinite(parsed.city.lon)
          ? { ...parsed.city }
          : defaults.city;

      const durations: PomodoroDurations = {
        focusMin:
          typeof parsed.pomodoroDurations?.focusMin === 'number' &&
          Number.isFinite(parsed.pomodoroDurations.focusMin)
            ? clamp(parsed.pomodoroDurations.focusMin, 1, 120)
            : defaults.pomodoroDurations.focusMin,
        shortBreakMin:
          typeof parsed.pomodoroDurations?.shortBreakMin === 'number' &&
          Number.isFinite(parsed.pomodoroDurations.shortBreakMin)
            ? clamp(parsed.pomodoroDurations.shortBreakMin, 1, 60)
            : defaults.pomodoroDurations.shortBreakMin,
        longBreakMin:
          typeof parsed.pomodoroDurations?.longBreakMin === 'number' &&
          Number.isFinite(parsed.pomodoroDurations.longBreakMin)
            ? clamp(parsed.pomodoroDurations.longBreakMin, 1, 90)
            : defaults.pomodoroDurations.longBreakMin,
      };

      return {
        themeMode: isValidThemeMode(parsed.themeMode) ? parsed.themeMode : defaults.themeMode,
        islandMode: isValidIslandMode(parsed.islandMode) ? parsed.islandMode : defaults.islandMode,
        glassBlur:
          typeof parsed.glassBlur === 'number' && Number.isFinite(parsed.glassBlur)
            ? clamp(parsed.glassBlur, 8, 36)
            : defaults.glassBlur,
        glassRefraction:
          typeof parsed.glassRefraction === 'number' && Number.isFinite(parsed.glassRefraction)
            ? clamp(parsed.glassRefraction, 0, 24)
            : defaults.glassRefraction,
        glassOpacity:
          typeof parsed.glassOpacity === 'number' && Number.isFinite(parsed.glassOpacity)
            ? clamp(parsed.glassOpacity, 0.15, 0.75)
            : defaults.glassOpacity,
        layoutLocked:
          typeof parsed.layoutLocked === 'boolean' ? parsed.layoutLocked : defaults.layoutLocked,
        activeDisplayId:
          typeof parsed.activeDisplayId === 'number' && Number.isFinite(parsed.activeDisplayId)
            ? parsed.activeDisplayId
            : defaults.activeDisplayId,
        autostart: typeof parsed.autostart === 'boolean' ? parsed.autostart : defaults.autostart,
        city,
        layoutsByDisplay: sanitizeLayouts(parsed.layoutsByDisplay),
        todos: sanitizeTodos(parsed.todos),
        pomodoroDurations: durations,
        activeScene: isValidSceneId(parsed.activeScene) ? parsed.activeScene : defaults.activeScene,
        heroClock: sanitizeHeroClock(parsed.heroClock, defaults.heroClock),
        atmosphere: sanitizeAtmosphere(parsed.atmosphere, defaults.atmosphere),
        horizonAudio: sanitizeHorizonAudio(parsed.horizonAudio, defaults.horizonAudio),
        dock: sanitizeDock(parsed.dock, defaults.dock),
        taskbar: sanitizeTaskbar(parsed.taskbar, defaults.taskbar),
        eco: sanitizeEco(parsed.eco, defaults.eco),
      };
    } catch {
      return defaults;
    }
  }

  private loadPomodoroFromDisk(): PomodoroState {
    const fallback = createInitialPomodoroState(this.config.pomodoroDurations);
    const today = getLocalDateString();
    try {
      if (!fs.existsSync(this.pomodoroPath)) {
        return fallback;
      }
      const rawText = fs.readFileSync(this.pomodoroPath, 'utf8');
      const parsed = JSON.parse(rawText) as Partial<PomodoroState>;
      const validPhase =
        parsed.phase === 'focus' || parsed.phase === 'shortBreak' || parsed.phase === 'longBreak'
          ? parsed.phase
          : 'focus';
      const sameDay = parsed.completedDate === today;
      const totalSec =
        typeof parsed.totalSec === 'number' && parsed.totalSec >= 60
          ? Math.round(parsed.totalSec)
          : fallback.totalSec;
      const remainingSec =
        typeof parsed.remainingSec === 'number' && parsed.remainingSec >= 0
          ? Math.min(totalSec, Math.round(parsed.remainingSec))
          : totalSec;

      return {
        phase: validPhase,
        running: false,
        remainingSec: remainingSec > 0 ? remainingSec : totalSec,
        totalSec,
        completedToday:
          sameDay && typeof parsed.completedToday === 'number'
            ? Math.max(0, parsed.completedToday)
            : 0,
        completedDate: today,
        activeTaskId: typeof parsed.activeTaskId === 'string' ? parsed.activeTaskId : null,
      };
    } catch {
      return fallback;
    }
  }

  getConfig(): AppConfig {
    return this.config;
  }

  getPomodoro(): PomodoroState {
    const today = getLocalDateString();
    if (this.pomodoro.completedDate !== today) {
      this.pomodoro = {
        ...this.pomodoro,
        completedToday: 0,
        completedDate: today,
      };
      this.savePomodoro(this.pomodoro);
    }
    return this.pomodoro;
  }

  savePomodoro(next: PomodoroState): PomodoroState {
    const today = getLocalDateString();
    this.pomodoro = {
      ...next,
      completedDate: next.completedDate || today,
      completedToday:
        next.completedDate && next.completedDate !== today
          ? 0
          : Math.max(0, next.completedToday),
    };
    try {
      writeJsonAtomic(this.pomodoroPath, this.pomodoro);
    } catch (error) {
      console.warn('Could not save Pomodoro state:', error);
    }
    return this.pomodoro;
  }

  ensureDisplayLayout(
    displayKey: string,
    workArea: { width: number; height: number }
  ): AppConfig {
    const existing = this.config.layoutsByDisplay[displayKey];
    const scale = getDisplayUiScale(workArea.width, workArea.height);
    const isLegacyCompactDefault =
      existing &&
      workArea.width < 1500 &&
      existing.spotify.x === 240 &&
      existing.spotify.y === 64 &&
      existing.telemetry.x === 240 &&
      existing.telemetry.y === 304 &&
      existing.clockWeather.x >= 912 &&
      existing.clockWeather.y === 64 &&
      existing.studyFocus.x >= 912 &&
      existing.studyFocus.y === 304;

    const isAsymmetricShowcase =
      Boolean(existing) &&
      this.config.activeScene === 'showcase' &&
      Math.abs(
        existing.spotify.x -
          (workArea.width -
            getScaledWidgetDimensions('clockWeather', scale).width -
            existing.clockWeather.x)
      ) > 6;

    const needsHeroPlacement =
      existing && (!existing.heroClock || existing.heroClock.x < 0 || existing.heroClock.y < 0);

    if (!existing || isLegacyCompactDefault || isAsymmetricShowcase) {
      const fresh = computeDefaultLayout(workArea.width, workArea.height, 'showcase');
      if (existing) {
        for (const id of WIDGET_IDS) {
          if (existing[id]) {
            fresh[id].visible = existing[id].visible;
          }
        }
      }
      this.config = {
        ...this.config,
        layoutsByDisplay: {
          ...this.config.layoutsByDisplay,
          [displayKey]: fresh,
        },
      };
      this.persistConfig();
    } else if (needsHeroPlacement) {
      const fresh = computeDefaultLayout(workArea.width, workArea.height, 'showcase');
      this.config = {
        ...this.config,
        layoutsByDisplay: {
          ...this.config.layoutsByDisplay,
          [displayKey]: {
            ...existing,
            heroClock: {
              ...fresh.heroClock,
              visible: existing.heroClock?.visible ?? true,
            },
          },
        },
      };
      this.persistConfig();
    }
    return this.config;
  }

  applyScene(
    displayKey: string,
    workArea: { width: number; height: number },
    scene: BuiltinSceneId
  ): AppConfig {
    const preset = SCENE_PRESETS[scene];
    if (!preset) {
      return this.config;
    }

    const baseLayout =
      this.config.layoutsByDisplay[displayKey] ??
      computeDefaultLayout(workArea.width, workArea.height, preset.layoutPreset);

    const nextLayout = {} as Record<WidgetId, WidgetPosition>;
    const fallbackLayout = computeDefaultLayout(workArea.width, workArea.height, preset.layoutPreset);
    for (const id of WIDGET_IDS) {
      const prev = baseLayout[id];
      const source =
        prev && prev.x >= 0 && prev.y >= 0 ? prev : fallbackLayout[id];
      nextLayout[id] = clampWidget(
        id,
        source.x,
        source.y,
        workArea.width,
        workArea.height,
        preset.widgets[id]
      );
    }

    this.config = {
      ...this.config,
      activeScene: scene,
      layoutsByDisplay: {
        ...this.config.layoutsByDisplay,
        [displayKey]: nextLayout,
      },
      atmosphere: {
        ...this.config.atmosphere,
        ...preset.atmosphere,
      },
      horizonAudio: {
        ...this.config.horizonAudio,
        enabled: preset.horizonAudio.enabled,
        style: preset.horizonAudio.style ?? this.config.horizonAudio.style,
      },
      dock: preset.dockMode
        ? {
            ...this.config.dock,
            mode: preset.dockMode,
          }
        : this.config.dock,
    };
    this.persistConfig();
    return this.config;
  }

  updateConfig(patch: Partial<AppConfig>): AppConfig {
    const prevAutostart = this.config.autostart;
    const next: AppConfig = {
      ...this.config,
      ...patch,
      city: patch.city ? { ...patch.city } : this.config.city,
      pomodoroDurations: patch.pomodoroDurations
        ? {
            focusMin: clamp(
              patch.pomodoroDurations.focusMin ?? this.config.pomodoroDurations.focusMin,
              1,
              120
            ),
            shortBreakMin: clamp(
              patch.pomodoroDurations.shortBreakMin ?? this.config.pomodoroDurations.shortBreakMin,
              1,
              60
            ),
            longBreakMin: clamp(
              patch.pomodoroDurations.longBreakMin ?? this.config.pomodoroDurations.longBreakMin,
              1,
              90
            ),
          }
        : this.config.pomodoroDurations,
      layoutsByDisplay: patch.layoutsByDisplay
        ? { ...this.config.layoutsByDisplay, ...sanitizeLayouts(patch.layoutsByDisplay) }
        : this.config.layoutsByDisplay,
      todos: patch.todos ? sanitizeTodos(patch.todos) : this.config.todos,
      heroClock: patch.heroClock
        ? sanitizeHeroClock({ ...this.config.heroClock, ...patch.heroClock }, this.config.heroClock)
        : this.config.heroClock,
      atmosphere: patch.atmosphere
        ? sanitizeAtmosphere(
            { ...this.config.atmosphere, ...patch.atmosphere },
            this.config.atmosphere
          )
        : this.config.atmosphere,
      horizonAudio: patch.horizonAudio
        ? sanitizeHorizonAudio(
            { ...this.config.horizonAudio, ...patch.horizonAudio },
            this.config.horizonAudio
          )
        : this.config.horizonAudio,
      dock: patch.dock
        ? sanitizeDock({ ...this.config.dock, ...patch.dock }, this.config.dock)
        : this.config.dock,
      taskbar: patch.taskbar
        ? sanitizeTaskbar({ ...this.config.taskbar, ...patch.taskbar }, this.config.taskbar)
        : this.config.taskbar,
      eco: patch.eco
        ? sanitizeEco({ ...this.config.eco, ...patch.eco }, this.config.eco)
        : this.config.eco,
    };

    next.themeMode = isValidThemeMode(next.themeMode) ? next.themeMode : this.config.themeMode;
    next.islandMode = isValidIslandMode(next.islandMode) ? next.islandMode : this.config.islandMode;
    next.activeScene = isValidSceneId(next.activeScene) ? next.activeScene : this.config.activeScene;
    next.glassBlur = clamp(next.glassBlur, 8, 36);
    next.glassRefraction = clamp(next.glassRefraction, 0, 24);
    next.glassOpacity = clamp(next.glassOpacity, 0.15, 0.75);

    this.config = next;
    if (patch.autostart !== undefined && patch.autostart !== prevAutostart) {
      this.applyAutostart(next.autostart);
    }
    this.persistConfig();
    return this.config;
  }

  updateWidgetPosition(
    displayKey: string,
    widgetId: WidgetId,
    pos: Partial<WidgetPosition>,
    workArea: { width: number; height: number }
  ): AppConfig {
    const currentLayout =
      this.config.layoutsByDisplay[displayKey] ??
      computeDefaultLayout(workArea.width, workArea.height, 'showcase');
    const prevWidget =
      currentLayout[widgetId] ??
      computeDefaultLayout(workArea.width, workArea.height, 'showcase')[widgetId];
    const scale = getDisplayUiScale(workArea.width, workArea.height);
    const dim = getScaledWidgetDimensions(widgetId, scale);
    const pad = 16;
    const nextX =
      pos.x !== undefined
        ? clamp(pos.x, pad, Math.max(pad, workArea.width - dim.width - pad))
        : prevWidget.x;
    const nextY =
      pos.y !== undefined
        ? clamp(pos.y, pad, Math.max(pad, workArea.height - dim.height - pad))
        : prevWidget.y;
    const nextVisible = pos.visible !== undefined ? pos.visible : prevWidget.visible;
    const visibilityChanged = pos.visible !== undefined && pos.visible !== prevWidget.visible;

    this.config = {
      ...this.config,
      activeScene: visibilityChanged ? 'custom' : this.config.activeScene,
      layoutsByDisplay: {
        ...this.config.layoutsByDisplay,
        [displayKey]: {
          ...currentLayout,
          [widgetId]: {
            x: Math.round(nextX),
            y: Math.round(nextY),
            visible: nextVisible,
          },
        },
      },
    };
    this.persistConfig();
    return this.config;
  }

  resetLayout(
    displayKey: string,
    workArea: { width: number; height: number },
    preset: LayoutPreset = 'showcase'
  ): AppConfig {
    const layout = computeDefaultLayout(workArea.width, workArea.height, preset);
    this.config = {
      ...this.config,
      layoutsByDisplay: {
        ...this.config.layoutsByDisplay,
        [displayKey]: layout,
      },
    };
    this.persistConfig();
    return this.config;
  }

  applyAutostart(enabled: boolean): void {
    try {
      const appPath = app.getAppPath();
      const quotedAppPath = appPath.includes(' ') ? `"${appPath}"` : appPath;
      app.setLoginItemSettings({
        openAtLogin: enabled,
        path: process.execPath,
        args: app.isPackaged ? [] : [quotedAppPath],
      });
    } catch {
      // Ignore login item failures on restricted environments
    }
  }

  private persistConfig(): void {
    try {
      writeJsonAtomic(this.configPath, this.config);
    } catch (error) {
      console.warn('Could not save Studio settings:', error);
    }
  }
}
