export type ThemeMode = 'auto' | 'light' | 'dark';
export type ResolvedTheme = 'light' | 'dark';
export type IslandMode = 'smart' | 'edge' | 'always' | 'hidden';
export type WidgetId = 'spotify' | 'telemetry' | 'clockWeather' | 'studyFocus' | 'heroClock';
export type LayoutPreset = 'bento' | 'corners' | 'study' | 'showcase';
export type SceneId = 'showcase' | 'focus' | 'dev' | 'zen' | 'custom';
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

export interface DockAppNotification {
  id: number;
  appId: string;
  appName: string;
}

export interface DockAppsSnapshot {
  pinned: DockPinnedItem[];
  running: DockRunningWindow[];
  notifications?: DockAppNotification[];
}

export interface DockActionPayload {
  hwnd?: string;
  exePath?: string;
  args?: string;
  acknowledgeAttention?: number[];
}

export type TrayIconActionKind = 'leftClick' | 'doubleClick' | 'rightClick' | 'middleClick';

export interface TrayIconItem {
  id: string;
  hwnd: string;
  uId: number;
  pid: number;
  processName: string;
  exePath: string;
  title: string;
  tooltip: string;
  iconDataUrl?: string | null;
  isPromoted: boolean;
  isNative: boolean;
  order: number;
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
  dominantColorHex?: string | null;
  updatedAt: number;
}

export interface LyricWord {
  timeSec: number;
  text: string;
}

export interface LyricLine {
  timeSec: number;
  endTimeSec?: number;
  text: string;
  words?: LyricWord[];
}

export interface LyricsQuery {
  title: string;
  artist?: string;
  album?: string;
  durationSec?: number;
}

export interface LyricsPayload {
  trackKey: string;
  synced: boolean;
  instrumental: boolean;
  lines: LyricLine[];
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
  blurredUrlBase?: string;
  style: 'fill' | 'fit' | 'stretch' | 'tile' | 'center';
  revision: number;
}

export interface InteractiveRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface WidgetPosition {
  x: number;
  y: number;
  visible: boolean;
  width?: number;
  height?: number;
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
  islandAutoHide?: IslandAutoHideState;
  runtime: WorkspaceRuntimeState;
  dockApps: DockAppsSnapshot;
  trayIcons?: TrayIconItem[];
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
  onIslandAutoHide?: (cb: (state: IslandAutoHideState) => void) => () => void;
  onRuntime(cb: (state: WorkspaceRuntimeState) => void): () => void;
  onDockApps(cb: (data: DockAppsSnapshot) => void): () => void;
  onTrayIcons?: (cb: (items: TrayIconItem[]) => void) => () => void;
  onSystemStatus?: (cb: (status: SystemStatusState) => void) => () => void;
  onToast(cb: (toast: ToastNotification) => void): () => void;
  onOpenSettings(cb: () => void): () => void;
  mediaAction(action: 'playPause' | 'next' | 'prev' | 'seek', positionSec?: number): void;
  setVolume(level?: number, mute?: boolean): void;
  requestProcesses(): void;
  setIgnoreMouse(windowKind: 'desktop' | 'island' | 'dock', ignore: boolean): void;
  setFocusable?: (windowKind: 'desktop' | 'island' | 'dock', focusable: boolean) => void;
  setIslandExpanded?: (expanded: boolean) => void;
  setDockPopoverOpen?: (open: boolean) => void;
  updateConfig(patch: Partial<AppConfig>): Promise<AppConfig>;
  updateWidgetPosition(displayKey: string, widgetId: WidgetId, pos: Partial<WidgetPosition>): Promise<AppConfig>;
  resetLayout(preset?: LayoutPreset): Promise<AppConfig>;
  applyScene(scene: Exclude<SceneId, 'custom'>): Promise<AppConfig>;
  dockAction(
    action: 'activate' | 'focus' | 'launch' | 'close' | 'openStart',
    payload?: DockActionPayload,
  ): void;
  pickDockApp(): Promise<DockPinnedItem | null>;
  requestDockApps(): void;
  requestTrayIcons?: (refresh?: boolean) => void;
  trayIconAction?: (
    id: string,
    action: TrayIconActionKind,
    screenPos?: { x: number; y: number },
  ) => void;
  getDockWindowPreviews?: (hwnds: string[]) => Promise<Record<string, string>>;
  systemControl?: (action: SystemControlAction, value?: number) => void;
  requestSystemStatus?: () => void;
  restoreTaskbar(): Promise<void>;
  toggleStudio(): Promise<boolean>;
  toggleEco(): Promise<PerformanceMode>;
  switchMonitor(displayId: number): Promise<void>;
  searchCity(query: string): Promise<CityResult[]>;
  selectCity(city: { name: string; country: string; lat: number; lon: number }): Promise<void>;
  refreshWeather(): Promise<void>;
  getLyrics?: (query: LyricsQuery) => Promise<LyricsPayload>;
  updatePomodoro(state: PomodoroState): void;
  openSpotify(): void;
  openExternal(url: string): void;
  reportInteractiveRects?: (windowKind: 'desktop' | 'island' | 'dock', rects: InteractiveRect[]) => void;
}

declare global {
  interface Window {
    liquidAPI?: LiquidAPI;
  }
}
