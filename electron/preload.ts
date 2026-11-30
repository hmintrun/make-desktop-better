import { contextBridge, ipcRenderer, IpcRendererEvent } from 'electron';
import type {
  AppConfig,
  AudioSpectrumState,
  CityResult,
  DisplayInfo,
  DockAppsSnapshot,
  DockPinnedItem,
  InitialStatePayload,
  IslandAutoHideState,
  LayoutPreset,
  LiquidAPI,
  MediaState,
  PerformanceMode,
  PomodoroState,
  ProcessInfo,
  SceneId,
  SystemControlAction,
  SystemStatusState,
  TelemetryState,
  ToastNotification,
  WallpaperInfo,
  WeatherState,
  WidgetId,
  WidgetPosition,
  WorkspaceRuntimeState,
} from './store';

function subscribe<T>(channel: string, cb: (payload: T) => void): () => void {
  const listener = (_event: IpcRendererEvent, payload: T) => {
    cb(payload);
  };
  ipcRenderer.on(channel, listener);
  return () => {
    ipcRenderer.removeListener(channel, listener);
  };
}

const liquidAPI: LiquidAPI = {
  getInitialState(): Promise<InitialStatePayload> {
    return ipcRenderer.invoke('state:get-initial');
  },

  onMedia(cb: (data: MediaState) => void): () => void {
    return subscribe<MediaState>('media:changed', cb);
  },

  onTelemetry(cb: (data: TelemetryState) => void): () => void {
    return subscribe<TelemetryState>('telemetry:changed', cb);
  },

  onAudioSpectrum(cb: (data: AudioSpectrumState) => void): () => void {
    return subscribe<AudioSpectrumState>('audio:spectrum', cb);
  },

  onProcesses(cb: (data: ProcessInfo[]) => void): () => void {
    return subscribe<ProcessInfo[]>('processes:changed', cb);
  },

  onConfig(cb: (config: AppConfig) => void): () => void {
    return subscribe<AppConfig>('config:changed', cb);
  },

  onDisplays(
    cb: (payload: { displays: DisplayInfo[]; activeDisplay: DisplayInfo }) => void
  ): () => void {
    return subscribe<{ displays: DisplayInfo[]; activeDisplay: DisplayInfo }>(
      'displays:changed',
      cb
    );
  },

  onWallpaper(cb: (wallpaper: WallpaperInfo) => void): () => void {
    return subscribe<WallpaperInfo>('wallpaper:changed', cb);
  },

  onWeather(cb: (weather: WeatherState | null) => void): () => void {
    return subscribe<WeatherState | null>('weather:changed', cb);
  },

  onPomodoro(cb: (state: PomodoroState) => void): () => void {
    return subscribe<PomodoroState>('pomodoro:changed', cb);
  },

  onIslandAutoHide(cb: (state: IslandAutoHideState) => void): () => void {
    return subscribe<IslandAutoHideState>('island:auto-hide', cb);
  },

  onRuntime(cb: (state: WorkspaceRuntimeState) => void): () => void {
    return subscribe<WorkspaceRuntimeState>('runtime:changed', cb);
  },

  onDockApps(cb: (data: DockAppsSnapshot) => void): () => void {
    return subscribe<DockAppsSnapshot>('dock:apps-changed', cb);
  },

  onSystemStatus(cb: (status: SystemStatusState) => void): () => void {
    return subscribe<SystemStatusState>('system:status', cb);
  },

  onToast(cb: (toast: ToastNotification) => void): () => void {
    return subscribe<ToastNotification>('toast:show', cb);
  },

  onOpenSettings(cb: () => void): () => void {
    const listener = () => {
      cb();
    };
    ipcRenderer.on('open-settings', listener);
    return () => {
      ipcRenderer.removeListener('open-settings', listener);
    };
  },

  mediaAction(
    action: 'playPause' | 'next' | 'prev' | 'seek',
    positionSec?: number
  ): void {
    ipcRenderer.send('media:action', action, positionSec);
  },

  setVolume(level?: number, mute?: boolean): void {
    ipcRenderer.send('audio:set-volume', level, mute);
  },

  requestProcesses(): void {
    ipcRenderer.send('processes:request');
  },

  setIgnoreMouse(windowKind: 'desktop' | 'island' | 'dock', ignore: boolean): void {
    ipcRenderer.send('window:set-ignore-mouse', windowKind, ignore);
  },

  setFocusable(windowKind: 'desktop' | 'island' | 'dock', focusable: boolean): void {
    ipcRenderer.send('window:set-focusable', windowKind, focusable);
  },

  setIslandExpanded(expanded: boolean): void {
    ipcRenderer.send('island:set-expanded', expanded);
  },

  setDockPopoverOpen(open: boolean): void {
    ipcRenderer.send('dock:set-popover-open', open);
  },

  updateConfig(patch: Partial<AppConfig>): Promise<AppConfig> {
    return ipcRenderer.invoke('config:update', patch);
  },

  updateWidgetPosition(
    displayKey: string,
    widgetId: WidgetId,
    pos: Partial<WidgetPosition>
  ): Promise<AppConfig> {
    return ipcRenderer.invoke('widget:update-position', displayKey, widgetId, pos);
  },

  resetLayout(preset?: LayoutPreset): Promise<AppConfig> {
    return ipcRenderer.invoke('layout:reset', preset);
  },

  applyScene(scene: Exclude<SceneId, 'custom'>): Promise<AppConfig> {
    return ipcRenderer.invoke('scene:apply', scene);
  },

  dockAction(
    action: 'activate' | 'focus' | 'launch' | 'close' | 'openStart',
    payload?: { hwnd?: string; exePath?: string; args?: string }
  ): void {
    ipcRenderer.send('dock:action', action, payload);
  },

  pickDockApp(): Promise<DockPinnedItem | null> {
    return ipcRenderer.invoke('dock:pick-app');
  },

  requestDockApps(): void {
    ipcRenderer.send('dock:request-apps');
  },

  systemControl(action: SystemControlAction, value?: number): void {
    ipcRenderer.send('system:control', action, value);
  },

  requestSystemStatus(): void {
    ipcRenderer.send('system:request-status');
  },

  restoreTaskbar(): Promise<void> {
    return ipcRenderer.invoke('taskbar:restore');
  },

  toggleStudio(): Promise<boolean> {
    return ipcRenderer.invoke('studio:toggle');
  },

  toggleEco(): Promise<PerformanceMode> {
    return ipcRenderer.invoke('eco:toggle');
  },

  switchMonitor(displayId: number): Promise<void> {
    return ipcRenderer.invoke('monitor:switch', displayId);
  },

  searchCity(query: string): Promise<CityResult[]> {
    return ipcRenderer.invoke('weather:search-city', query);
  },

  selectCity(city: {
    name: string;
    country: string;
    lat: number;
    lon: number;
  }): Promise<void> {
    return ipcRenderer.invoke('weather:select-city', city);
  },

  refreshWeather(): Promise<void> {
    return ipcRenderer.invoke('weather:refresh');
  },

  updatePomodoro(state: PomodoroState): void {
    ipcRenderer.send('pomodoro:update', state);
  },

  openSpotify(): void {
    ipcRenderer.send('app:open-spotify');
  },

  openExternal(url: string): void {
    ipcRenderer.send('app:open-external', url);
  },
};

contextBridge.exposeInMainWorld('liquidAPI', liquidAPI);
