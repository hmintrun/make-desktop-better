import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Clock,
  Code2,
  ExternalLink,
  Eye,
  EyeOff,
  Feather,
  Gauge,
  Layers,
  LayoutGrid,
  Leaf,
  Lock,
  MapPin,
  Minus,
  Monitor,
  PanelBottom,
  PanelTop,
  Plus,
  Power,
  RotateCcw,
  Search,
  Settings,
  SlidersHorizontal,
  Sparkles,
  Target,
  Unlock,
  Waves,
  Wind,
  Zap,
} from 'lucide-react';
import type {
  AppConfig,
  AtmosphereConfig,
  CityResult,
  DisplayInfo,
  DockConfig,
  DockIconStyle,
  DockMode,
  EcoConfig,
  HeroClockConfig,
  HeroClockFont,
  HorizonAudioConfig,
  IslandMode,
  LayoutPreset,
  PerformanceMode,
  ResolvedTheme,
  SceneId,
  TaskbarConfig,
  TaskbarStyle,
  ThemeMode,
  WidgetId,
  WorkspaceRuntimeState,
} from '../../lib/types';
import { SCENE_PRESETS, type BuiltinSceneId } from '../../lib/scenes';

export interface ControlCenterProps {
  config: AppConfig;
  displays: DisplayInfo[];
  activeDisplay: DisplayInfo | null;
  theme: ResolvedTheme;
  compact?: boolean;
  runtime?: WorkspaceRuntimeState | null;
  onUpdateConfig: (patch: Partial<AppConfig>) => void;
  onSwitchMonitor: (displayId: number) => void;
  onResetLayout: (preset: LayoutPreset) => void;
  onSearchCity: (q: string) => Promise<CityResult[]>;
  onSelectCity: (city: { name: string; country: string; lat: number; lon: number }) => void;
  onToggleWidget: (id: WidgetId) => void;
  onApplyScene?: (scene: Exclude<SceneId, 'custom'>) => void;
  onRestoreTaskbar?: () => void;
  onToggleStudio?: () => void;
  onToggleEco?: () => void;
}

type ControlTab = 'space' | 'widgets' | 'dock' | 'system';

const CONTROL_TABS: { id: ControlTab; label: string; icon: React.ReactNode }[] = [
  { id: 'space', label: 'Không gian', icon: <Layers className="w-3 h-3" /> },
  { id: 'widgets', label: 'Widget', icon: <LayoutGrid className="w-3 h-3" /> },
  { id: 'dock', label: 'Dock', icon: <PanelBottom className="w-3 h-3" /> },
  { id: 'system', label: 'Hệ thống', icon: <SlidersHorizontal className="w-3 h-3" /> },
];

const SCENE_LIST: { id: BuiltinSceneId; icon: React.ReactNode; accent: string }[] = [
  { id: 'showcase', icon: <Sparkles className="w-3.5 h-3.5" />, accent: 'text-sky-400' },
  { id: 'focus', icon: <Target className="w-3.5 h-3.5" />, accent: 'text-amber-400' },
  { id: 'dev', icon: <Code2 className="w-3.5 h-3.5" />, accent: 'text-violet-400' },
  { id: 'zen', icon: <Feather className="w-3.5 h-3.5" />, accent: 'text-emerald-400' },
];

const PERF_MODES: { id: PerformanceMode; label: string; sub: string; shortcut?: string }[] = [
  { id: 'epic', label: 'Hoành tráng', sub: '30fps • Đầy đủ' },
  { id: 'balanced', label: 'Cân bằng', sub: '24fps • Mượt' },
  { id: 'ultraLight', label: 'Siêu nhẹ', sub: '0% GPU', shortcut: 'Ctrl+Alt+E' },
];

const WIDGET_ITEMS: { id: WidgetId; label: string }[] = [
  { id: 'heroClock', label: 'Hero Clock' },
  { id: 'spotify', label: 'Spotify' },
  { id: 'telemetry', label: 'Hệ thống' },
  { id: 'clockWeather', label: 'Thời tiết' },
  { id: 'studyFocus', label: 'Học tập' },
];

const HERO_FONT_OPTIONS: { id: HeroClockFont; label: string }[] = [
  { id: 'liquid', label: 'Liquid' },
  { id: 'editorial', label: 'Editorial' },
  { id: 'mono', label: 'Mono' },
];

const HORIZON_STYLES: { id: HorizonAudioConfig['style']; label: string }[] = [
  { id: 'ribbon', label: 'Sóng lỏng' },
  { id: 'bars', label: 'Cột kính' },
  { id: 'halo', label: 'Vầng quang' },
];

const DOCK_MODES: { id: DockMode; label: string }[] = [
  { id: 'smart', label: 'Tự ẩn thông minh' },
  { id: 'always', label: 'Luôn nổi' },
  { id: 'desktop', label: 'Chỉ Desktop' },
  { id: 'hidden', label: 'Ẩn' },
];

const TASKBAR_STYLES: { id: TaskbarStyle; label: string }[] = [
  { id: 'default', label: 'Mặc định' },
  { id: 'clear', label: 'Trong suốt' },
  { id: 'acrylic', label: 'Acrylic' },
  { id: 'blur', label: 'Kính mờ' },
];

const THEME_OPTIONS: { id: ThemeMode; label: string }[] = [
  { id: 'auto', label: 'Auto' },
  { id: 'light', label: 'Light' },
  { id: 'dark', label: 'Dark' },
];

const ISLAND_MODE_OPTIONS: { id: IslandMode; label: string; hint: string }[] = [
  {
    id: 'smart',
    label: 'Thông minh',
    hint: 'Hiện ở Desktop • Tự gọn sát mép trên khi mở trình duyệt/app',
  },
  {
    id: 'edge',
    label: 'Mép trên',
    hint: 'Luôn gọn thành vạch mảnh 4px • Rê chuột lên cạnh trên để mở',
  },
  {
    id: 'always',
    label: 'Luôn hiện',
    hint: 'Luôn hiển thị nổi ở cạnh trên màn hình',
  },
  {
    id: 'hidden',
    label: 'Ẩn',
    hint: 'Đã tắt Dynamic Island • Mở lại từ nút Control Center trên Dock hoặc khay hệ thống',
  },
];

const PRESETS: { id: LayoutPreset; label: string }[] = [
  { id: 'showcase', label: 'Showcase' },
  { id: 'bento', label: 'Bento' },
  { id: 'corners', label: 'Góc thoáng' },
  { id: 'study', label: 'Học tập' },
];

const DEFAULT_HERO_CLOCK: HeroClockConfig = {
  font: 'liquid',
  showSeconds: false,
  showDayProgress: true,
  showGreeting: true,
  countdowns: [],
};

const DEFAULT_ATMOSPHERE: AtmosphereConfig = {
  enabled: true,
  weatherParticles: true,
  ambientAurora: true,
  cursorRipple: true,
  intensity: 0.72,
};

const DEFAULT_HORIZON_AUDIO: HorizonAudioConfig = {
  enabled: true,
  style: 'ribbon',
  opacity: 0.75,
};

const DEFAULT_DOCK: DockConfig = {
  enabled: true,
  mode: 'smart',
  iconStyle: 'squircle-color',
  magnification: true,
  attentionBounce: true,
  showRunningApps: true,
  showSceneSwitcher: false,
  groupWindows: true,
  pinnedItems: [],
};

const DEFAULT_TASKBAR: TaskbarConfig = {
  hybridAutoHide: false,
  style: 'default',
  centerAlign: true,
  compactSearch: true,
};

const DEFAULT_ECO: EcoConfig = {
  performanceMode: 'balanced',
  pauseWhenOccluded: true,
  pauseOnFullscreen: true,
  autoEcoOnBattery: true,
  batteryThresholdPct: 30,
  studioEnabled: true,
};

function ToggleSwitch({
  checked,
  isLight,
  accent = 'emerald',
}: {
  checked: boolean;
  isLight: boolean;
  accent?: 'emerald' | 'sky';
}) {
  const onClass = accent === 'sky' ? 'bg-sky-500 justify-end' : 'bg-emerald-500 justify-end';
  return (
    <span
      role="switch"
      aria-checked={checked}
      className={`w-7 h-4 rounded-full p-0.5 transition-colors flex items-center flex-shrink-0 ${
        checked ? onClass : isLight ? 'bg-slate-900/20 justify-start' : 'bg-white/20 justify-start'
      }`}
    >
      <span className="w-3 h-3 rounded-full bg-white shadow-sm" />
    </span>
  );
}

/**
 * 4-tab Apple Liquid Glass Control Center v2 for Scenes, Smart Eco, Widgets, Living Effects,
 * Hybrid Liquid Dock, Windows 11 Taskbar Makeover, and System Glass Optics.
 */
export const ControlCenter = React.memo(function ControlCenter({
  config,
  displays,
  activeDisplay,
  theme,
  compact = false,
  runtime = null,
  onUpdateConfig,
  onSwitchMonitor,
  onResetLayout,
  onSearchCity,
  onSelectCity,
  onToggleWidget,
  onApplyScene,
  onRestoreTaskbar,
  onToggleStudio,
  onToggleEco,
}: ControlCenterProps) {
  const isLight = theme === 'light';
  const [activeTab, setActiveTab] = useState<ControlTab>('space');
  const [cityQuery, setCityQuery] = useState('');
  const [cityResults, setCityResults] = useState<CityResult[]>([]);
  const [searching, setSearching] = useState(false);
  const searchTimerRef = useRef<number | null>(null);
  const cityInputFocusedRef = useRef(false);

  const heroClock = config.heroClock ?? DEFAULT_HERO_CLOCK;
  const atmosphere = config.atmosphere ?? DEFAULT_ATMOSPHERE;
  const horizonAudio = config.horizonAudio ?? DEFAULT_HORIZON_AUDIO;
  const dock = config.dock ?? DEFAULT_DOCK;
  const taskbar = config.taskbar ?? DEFAULT_TASKBAR;
  const eco = config.eco ?? DEFAULT_ECO;
  const activeScene: SceneId = config.activeScene ?? 'showcase';

  useEffect(() => {
    return () => {
      if (cityInputFocusedRef.current) {
        cityInputFocusedRef.current = false;
        window.liquidAPI?.setFocusable?.('island', false);
      }
    };
  }, []);

  useEffect(() => {
    if (activeTab !== 'system' && cityInputFocusedRef.current) {
      cityInputFocusedRef.current = false;
      window.liquidAPI?.setFocusable?.('island', false);
    }
  }, [activeTab]);

  useEffect(() => {
    const q = cityQuery.trim();
    if (searchTimerRef.current !== null) {
      window.clearTimeout(searchTimerRef.current);
      searchTimerRef.current = null;
    }
    if (q.length < 2) {
      setCityResults([]);
      setSearching(false);
      return;
    }

    setSearching(true);
    searchTimerRef.current = window.setTimeout(() => {
      void onSearchCity(q)
        .then((res) => {
          setCityResults(Array.isArray(res) ? res.slice(0, 5) : []);
        })
        .catch(() => {
          setCityResults([]);
        })
        .finally(() => {
          setSearching(false);
        });
    }, 280);

    return () => {
      if (searchTimerRef.current !== null) {
        window.clearTimeout(searchTimerRef.current);
      }
    };
  }, [cityQuery, onSearchCity]);

  const activeLayout = useMemo(() => {
    const key = activeDisplay ? String(activeDisplay.id) : Object.keys(config.layoutsByDisplay)[0];
    return key ? config.layoutsByDisplay[key] : undefined;
  }, [activeDisplay, config.layoutsByDisplay]);

  const resourceStatus = useMemo(() => {
    const studioOn = runtime ? runtime.studioEnabled : eco.studioEnabled;
    const effectiveMode: PerformanceMode = runtime?.effectivePerformanceMode ?? eco.performanceMode;

    if (!studioOn) {
      return {
        label: 'Studio đang ẩn',
        badge: '0% CPU',
        dotClass: 'bg-slate-400',
        toneClass: isLight
          ? 'bg-slate-900/8 border-slate-900/14 text-[#0F172A]'
          : 'bg-white/8 border-white/14 text-slate-200',
      };
    }

    if (runtime?.frozen) {
      const reason = runtime.fullscreenActive
        ? 'Fullscreen'
        : runtime.desktopOccluded
          ? 'bị che'
          : 'tạm dừng';
      return {
        label: `Đang ngủ • 0% GPU (${reason})`,
        badge: 'Eco Sleep',
        dotClass: 'bg-sky-400',
        toneClass: isLight
          ? 'bg-sky-500/12 border-sky-500/28 text-sky-900'
          : 'bg-sky-500/15 border-sky-400/28 text-sky-100',
      };
    }

    if (effectiveMode === 'ultraLight') {
      return {
        label: 'Chế độ Siêu nhẹ (Eco)',
        badge: runtime?.onBattery ? 'Pin • Eco' : '0% Canvas',
        dotClass: 'bg-emerald-400',
        toneClass: isLight
          ? 'bg-emerald-500/12 border-emerald-500/30 text-emerald-950'
          : 'bg-emerald-500/16 border-emerald-400/30 text-emerald-100',
      };
    }

    if (effectiveMode === 'epic') {
      return {
        label: 'Đang hoạt động • Hoành tráng',
        badge: '30 FPS',
        dotClass: 'bg-violet-400',
        toneClass: isLight
          ? 'bg-violet-500/10 border-violet-500/25 text-violet-950'
          : 'bg-violet-500/14 border-violet-400/28 text-violet-100',
      };
    }

    return {
      label: 'Đang hoạt động • Cân bằng',
      badge: runtime?.onBattery ? 'Pin • 24 FPS' : '24 FPS',
      dotClass: 'bg-emerald-400',
      toneClass: isLight
        ? 'bg-white/55 border-white/85 text-[#0F172A]'
        : 'bg-white/9 border-white/16 text-slate-100',
    };
  }, [runtime, eco.studioEnabled, eco.performanceMode, isLight]);

  const cardBg = isLight
    ? 'bg-white/46 border-white/75'
    : 'bg-white/[0.07] border-white/14';
  const pillBtn = isLight
    ? 'bg-white/58 hover:bg-white/85 border-white/85 text-[#0F172A]'
    : 'bg-white/10 hover:bg-white/20 border-white/18 text-slate-100';
  const activeBtn = isLight
    ? 'bg-[#0F172A] text-white border-[#0F172A]'
    : 'bg-white text-[#0F172A] border-white';
  const mutedText = isLight ? 'text-[#0F172A]/58' : 'text-slate-200/58';
  const kbdBadge = isLight
    ? 'bg-slate-900/10 text-[#0F172A]/75 border-slate-900/12'
    : 'bg-white/12 text-slate-100/80 border-white/15';

  const pad = compact ? 'p-2' : 'p-2.5';
  const sectionGap = compact ? 'space-y-1.5' : 'space-y-2.5';
  const studioActive = runtime ? runtime.studioEnabled : eco.studioEnabled;

  const handleSceneClick = (sceneId: BuiltinSceneId) => {
    if (onApplyScene) {
      onApplyScene(sceneId);
    } else {
      const preset = SCENE_PRESETS[sceneId];
      onUpdateConfig({
        activeScene: sceneId,
        atmosphere: { ...atmosphere, ...preset.atmosphere },
        horizonAudio: {
          ...horizonAudio,
          enabled: preset.horizonAudio.enabled,
          style: preset.horizonAudio.style ?? horizonAudio.style,
        },
        dock: preset.dockMode ? { ...dock, mode: preset.dockMode } : dock,
      });
    }
  };

  const handleStudioClick = () => {
    if (onToggleStudio) {
      onToggleStudio();
    } else {
      onUpdateConfig({ eco: { ...eco, studioEnabled: !eco.studioEnabled } });
    }
  };

  const handlePerformanceModeClick = (mode: PerformanceMode) => {
    if (mode === 'ultraLight' && eco.performanceMode !== 'ultraLight' && onToggleEco) {
      onToggleEco();
      return;
    }
    onUpdateConfig({ eco: { ...eco, performanceMode: mode } });
  };

  const handleRestoreTaskbarClick = () => {
    if (onRestoreTaskbar) {
      onRestoreTaskbar();
    } else {
      onUpdateConfig({
        taskbar: {
          hybridAutoHide: false,
          style: 'default',
          centerAlign: true,
          compactSearch: false,
        },
      });
    }
  };

  return (
    <div className="w-full text-[11px] select-none flex flex-col gap-2" data-no-drag="true">
      {/* 4-Tab Liquid Glass Segmented Pill Bar */}
      <div
        role="tablist"
        aria-label="Danh mục cài đặt"
        className={`grid grid-cols-4 gap-1 p-0.5 rounded-full border ${
          isLight ? 'bg-white/45 border-white/80' : 'bg-white/[0.06] border-white/14'
        }`}
      >
        {CONTROL_TABS.map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => setActiveTab(tab.id)}
              className={`px-1.5 py-1 rounded-full text-[10.5px] font-semibold flex items-center justify-center gap-1 cursor-pointer transition-colors ${
                active
                  ? activeBtn
                  : isLight
                    ? 'text-[#0F172A]/72 hover:bg-white/60'
                    : 'text-slate-200/72 hover:bg-white/10'
              }`}
            >
              {tab.icon}
              <span className="truncate">{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* Scrollable Tab Body (fits cleanly inside 380px Dynamic Island window) */}
      <div
        className={`${compact ? 'max-h-[256px]' : 'max-h-[420px]'} overflow-y-auto overflow-x-hidden pr-0.5 liquid-scroll ${sectionGap}`}
      >
        {/* ==================== TAB 1: KHÔNG GIAN (SCENES & SMART ECO) ==================== */}
        {activeTab === 'space' && (
          <>
            {/* Live Resource Status Pill */}
            <div
              className={`rounded-2xl border px-2.5 py-1.5 flex items-center justify-between gap-2 ${resourceStatus.toneClass}`}
            >
              <div className="flex items-center gap-2 min-w-0">
                <span className="relative flex h-2 w-2 flex-shrink-0">
                  <span
                    className={`relative inline-flex rounded-full h-2 w-2 ${resourceStatus.dotClass}`}
                  />
                </span>
                <span className="font-semibold truncate text-[11px]">{resourceStatus.label}</span>
              </div>
              <span
                className={`px-1.5 py-0.5 rounded-full border text-[10px] font-semibold tabular-nums flex-shrink-0 ${kbdBadge}`}
              >
                {resourceStatus.badge}
              </span>
            </div>

            {/* Master Studio Toggle */}
            <button
              type="button"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={handleStudioClick}
              className={`w-full rounded-2xl border ${pad} ${cardBg} flex items-center justify-between gap-2 cursor-pointer transition-colors`}
            >
              <div className="flex items-center gap-2 min-w-0">
                <Power
                  className={`w-3.5 h-3.5 flex-shrink-0 ${
                    studioActive ? 'text-emerald-500' : 'text-slate-400'
                  }`}
                />
                <span className="font-semibold truncate">Bật / Tắt toàn bộ Desktop Studio</span>
              </div>
              <div className="flex items-center gap-1.5 flex-shrink-0">
                <span className={`px-1.5 py-0.5 rounded-md border text-[10px] font-mono ${kbdBadge}`}>
                  Ctrl+Alt+D
                </span>
                <ToggleSwitch checked={studioActive} isLight={isLight} />
              </div>
            </button>

            {/* Quick Dynamic Island Master Toggle */}
            <button
              type="button"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() =>
                onUpdateConfig({
                  islandMode: config.islandMode === 'hidden' ? 'smart' : 'hidden',
                })
              }
              className={`w-full rounded-2xl border ${pad} ${cardBg} flex items-center justify-between gap-2 cursor-pointer transition-colors`}
            >
              <div className="flex items-center gap-2 min-w-0">
                <PanelTop
                  className={`w-3.5 h-3.5 flex-shrink-0 ${
                    config.islandMode !== 'hidden' ? 'text-violet-400' : 'text-slate-400'
                  }`}
                />
                <span className="font-semibold truncate">Bật / Tắt Dynamic Island</span>
              </div>
              <div className="flex items-center gap-1.5 flex-shrink-0">
                <span className={`text-[10px] font-medium ${mutedText}`}>
                  {config.islandMode === 'hidden' ? 'Đang tắt' : 'Đang bật'}
                </span>
                <ToggleSwitch checked={config.islandMode !== 'hidden'} isLight={isLight} />
              </div>
            </button>

            {/* 4 1-Click Scene Cards */}
            <div className={`rounded-2xl border ${pad} ${cardBg} space-y-1.5`}>
              <div className="flex items-center justify-between">
                <span className="font-semibold flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 text-sky-500" />
                  Không gian 1-chạm
                </span>
                {activeScene === 'custom' && (
                  <span className={`text-[10px] font-medium ${mutedText}`}>Tùy chỉnh</span>
                )}
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                {SCENE_LIST.map((item) => {
                  const preset = SCENE_PRESETS[item.id];
                  const active = activeScene === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={() => handleSceneClick(item.id)}
                      className={`px-2.5 py-1.5 rounded-xl border text-left flex items-center justify-between gap-1.5 cursor-pointer transition-colors ${
                        active ? activeBtn : pillBtn
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="font-semibold text-[11px] leading-tight truncate">
                          {preset.name}
                        </div>
                        <div
                          className={`text-[10px] leading-tight truncate ${
                            active ? 'opacity-75' : mutedText
                          }`}
                        >
                          {preset.labelVi}
                        </div>
                      </div>
                      <span className={active ? 'opacity-95' : item.accent}>{item.icon}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 3 Performance Modes */}
            <div className={`rounded-2xl border ${pad} ${cardBg} space-y-1.5`}>
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold flex items-center gap-1.5">
                  <Gauge className="w-3.5 h-3.5 text-emerald-500" />
                  Hiệu năng & Eco
                </span>
                <button
                  type="button"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={() =>
                    onToggleEco
                      ? onToggleEco()
                      : onUpdateConfig({
                          eco: {
                            ...eco,
                            performanceMode:
                              eco.performanceMode === 'ultraLight' ? 'balanced' : 'ultraLight',
                          },
                        })
                  }
                  className={`px-1.5 py-0.5 rounded-md border text-[10px] font-mono cursor-pointer transition-colors ${kbdBadge}`}
                  title="Chuyển nhanh chế độ Siêu nhẹ (Eco)"
                >
                  Ctrl+Alt+E
                </button>
              </div>
              <div className="grid grid-cols-3 gap-1">
                {PERF_MODES.map((mode) => {
                  const active = eco.performanceMode === mode.id;
                  const isUltra = mode.id === 'ultraLight';
                  return (
                    <button
                      key={mode.id}
                      type="button"
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={() => handlePerformanceModeClick(mode.id)}
                      className={`px-1.5 py-1.5 rounded-xl border text-center cursor-pointer transition-colors ${
                        active
                          ? isUltra
                            ? 'bg-emerald-500 text-white border-emerald-400'
                            : activeBtn
                          : pillBtn
                      }`}
                    >
                      <div className="font-semibold text-[10.5px] leading-tight flex items-center justify-center gap-1">
                        {isUltra && <Leaf className="w-2.5 h-2.5 flex-shrink-0" />}
                        <span className="truncate">{mode.label}</span>
                      </div>
                      <div className={`text-[10px] mt-0.5 ${active ? 'opacity-85' : mutedText}`}>
                        {mode.sub}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 3 Smart Eco Toggles */}
            <div className={`rounded-2xl border ${pad} ${cardBg} space-y-1.5`}>
              <div className="font-semibold flex items-center gap-1.5 text-[10.5px]">
                <Zap className="w-3 h-3 text-amber-400" />
                <span>Smart Eco tự động</span>
              </div>

              {[
                {
                  key: 'pauseWhenOccluded' as const,
                  label: 'Tự ngủ 0% GPU khi bị che',
                  checked: eco.pauseWhenOccluded,
                },
                {
                  key: 'pauseOnFullscreen' as const,
                  label: 'Tự ngủ khi Fullscreen / Game',
                  checked: eco.pauseOnFullscreen,
                },
                {
                  key: 'autoEcoOnBattery' as const,
                  label: 'Tự chuyển Eco khi pin yếu / rút sạc',
                  checked: eco.autoEcoOnBattery,
                },
              ].map((item) => (
                <button
                  key={item.key}
                  type="button"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={() =>
                    onUpdateConfig({
                      eco: { ...eco, [item.key]: !item.checked },
                    })
                  }
                  className="w-full py-0.5 flex items-center justify-between gap-2 text-left cursor-pointer"
                >
                  <span className="text-[10.5px] font-medium truncate">{item.label}</span>
                  <ToggleSwitch checked={item.checked} isLight={isLight} />
                </button>
              ))}

              {eco.autoEcoOnBattery && (
                <div className="pt-1 border-t border-white/10 space-y-1">
                  <div className="flex items-center justify-between text-[10.5px]">
                    <span className="font-medium">Ngưỡng pin chuyển Siêu nhẹ</span>
                    <span className={`tabular-nums font-semibold ${mutedText}`}>
                      {eco.batteryThresholdPct}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={15}
                    max={50}
                    step={5}
                    aria-label="Ngưỡng pin chuyển Siêu nhẹ"
                    value={Math.min(50, Math.max(15, eco.batteryThresholdPct))}
                    onPointerDown={(e) => e.stopPropagation()}
                    onChange={(e) =>
                      onUpdateConfig({
                        eco: { ...eco, batteryThresholdPct: Number(e.target.value) },
                      })
                    }
                    className="w-full h-1.5 accent-emerald-500 cursor-pointer"
                  />
                </div>
              )}
            </div>
          </>
        )}

        {/* ==================== TAB 2: WIDGET (WIDGETS & LIVING EFFECTS) ==================== */}
        {activeTab === 'widgets' && (
          <>
            {/* 5 Widget Visibility Toggles */}
            <div className={`rounded-2xl border ${pad} ${cardBg} space-y-1.5`}>
              <div className="font-semibold flex items-center gap-1.5">
                <LayoutGrid className="w-3.5 h-3.5 text-sky-500" />
                <span>Hiển thị 5 Widget</span>
              </div>
              <div className="grid grid-cols-2 gap-1">
                {WIDGET_ITEMS.map((w, idx) => {
                  const visible = activeLayout?.[w.id]?.visible ?? true;
                  return (
                    <button
                      key={w.id}
                      type="button"
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={() => onToggleWidget(w.id)}
                      className={`px-2 py-1 rounded-xl border text-[10.5px] font-medium flex items-center justify-between gap-1.5 cursor-pointer transition-colors ${
                        idx === 0 ? 'col-span-2' : ''
                      } ${visible ? pillBtn : `${cardBg} opacity-55`}`}
                    >
                      <span className="truncate">{w.label}</span>
                      {visible ? (
                        <Eye className="w-3 h-3 text-emerald-500 flex-shrink-0" />
                      ) : (
                        <EyeOff className="w-3 h-3 opacity-60 flex-shrink-0" />
                      )}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Hero Clock Controls */}
            <div className={`rounded-2xl border ${pad} ${cardBg} space-y-1.5`}>
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold flex items-center gap-1.5">
                  <Clock className="w-3.5 h-3.5 text-indigo-400" />
                  Hero Clock
                </span>
                <div className="flex items-center gap-1">
                  {HERO_FONT_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={() =>
                        onUpdateConfig({ heroClock: { ...heroClock, font: opt.id } })
                      }
                      className={`px-2 py-0.5 rounded-full border text-[10px] font-semibold cursor-pointer transition-colors ${
                        heroClock.font === opt.id ? activeBtn : pillBtn
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2 pt-0.5">
                <button
                  type="button"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={() =>
                    onUpdateConfig({
                      heroClock: { ...heroClock, showSeconds: !heroClock.showSeconds },
                    })
                  }
                  className="flex items-center justify-between gap-1.5 cursor-pointer"
                >
                  <span className="text-[10.5px] font-medium">Hiện giây</span>
                  <ToggleSwitch checked={heroClock.showSeconds} isLight={isLight} accent="sky" />
                </button>
                <button
                  type="button"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={() =>
                    onUpdateConfig({
                      heroClock: { ...heroClock, showDayProgress: !heroClock.showDayProgress },
                    })
                  }
                  className="flex items-center justify-between gap-1.5 cursor-pointer"
                >
                  <span className="text-[10.5px] font-medium">Tiến độ ngày</span>
                  <ToggleSwitch checked={heroClock.showDayProgress} isLight={isLight} accent="sky" />
                </button>
                <button
                  type="button"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={() =>
                    onUpdateConfig({
                      heroClock: { ...heroClock, showGreeting: !heroClock.showGreeting },
                    })
                  }
                  className="col-span-2 flex items-center justify-between gap-1.5 cursor-pointer"
                >
                  <span className="text-[10.5px] font-medium">Lời chào theo buổi</span>
                  <ToggleSwitch checked={heroClock.showGreeting} isLight={isLight} accent="sky" />
                </button>
              </div>
            </div>

            {/* Pomodoro Durations Quick Presets & Stepper */}
            <div className={`rounded-2xl border ${pad} ${cardBg} space-y-1.5`}>
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold flex items-center gap-1.5">
                  <Target className="w-3.5 h-3.5 text-sky-400" />
                  Thời lượng Pomodoro
                </span>
                <span className={`text-[10px] font-semibold tabular-nums ${mutedText}`}>
                  {config.pomodoroDurations.focusMin}/{config.pomodoroDurations.shortBreakMin}/
                  {config.pomodoroDurations.longBreakMin} phút
                </span>
              </div>
              <div className="flex items-center justify-between gap-1.5">
                <div className="grid grid-cols-2 gap-1 flex-1">
                  {[
                    { label: '25/5/15', focusMin: 25, shortBreakMin: 5, longBreakMin: 15 },
                    { label: '50/10/20', focusMin: 50, shortBreakMin: 10, longBreakMin: 20 },
                  ].map((preset) => {
                    const active =
                      config.pomodoroDurations.focusMin === preset.focusMin &&
                      config.pomodoroDurations.shortBreakMin === preset.shortBreakMin &&
                      config.pomodoroDurations.longBreakMin === preset.longBreakMin;
                    return (
                      <button
                        key={preset.label}
                        type="button"
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={() =>
                          onUpdateConfig({
                            pomodoroDurations: {
                              focusMin: preset.focusMin,
                              shortBreakMin: preset.shortBreakMin,
                              longBreakMin: preset.longBreakMin,
                            },
                          })
                        }
                        className={`px-2 py-1 rounded-xl border text-[10px] font-semibold cursor-pointer transition-colors ${
                          active ? activeBtn : pillBtn
                        }`}
                      >
                        {preset.label}
                      </button>
                    );
                  })}
                </div>
                <div className="flex items-center gap-1 flex-shrink-0">
                  <button
                    type="button"
                    aria-label="Giảm thời gian tập trung"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={() =>
                      onUpdateConfig({
                        pomodoroDurations: {
                          ...config.pomodoroDurations,
                          focusMin: Math.max(5, config.pomodoroDurations.focusMin - 5),
                        },
                      })
                    }
                    className={`w-6 h-6 rounded-lg border flex items-center justify-center cursor-pointer ${pillBtn}`}
                  >
                    <Minus className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    aria-label="Tăng thời gian tập trung"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={() =>
                      onUpdateConfig({
                        pomodoroDurations: {
                          ...config.pomodoroDurations,
                          focusMin: Math.min(90, config.pomodoroDurations.focusMin + 5),
                        },
                      })
                    }
                    className={`w-6 h-6 rounded-lg border flex items-center justify-center cursor-pointer ${pillBtn}`}
                  >
                    <Plus className="w-3 h-3" />
                  </button>
                </div>
              </div>
            </div>

            {/* Living Atmosphere Controls */}
            <div className={`rounded-2xl border ${pad} ${cardBg} space-y-1.5`}>
              <button
                type="button"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={() =>
                  onUpdateConfig({
                    atmosphere: { ...atmosphere, enabled: !atmosphere.enabled },
                  })
                }
                className="w-full flex items-center justify-between gap-2 cursor-pointer"
              >
                <span className="font-semibold flex items-center gap-1.5">
                  <Wind className="w-3.5 h-3.5 text-cyan-400" />
                  Living Atmosphere
                </span>
                <ToggleSwitch checked={atmosphere.enabled} isLight={isLight} />
              </button>

              <div
                inert={!atmosphere.enabled || undefined}
                className={`space-y-1.5 ${atmosphere.enabled ? '' : 'opacity-50 pointer-events-none'}`}
              >
                <div className="grid grid-cols-3 gap-1">
                  {[
                    {
                      key: 'weatherParticles' as const,
                      label: 'Hạt thời tiết',
                      checked: atmosphere.weatherParticles,
                    },
                    {
                      key: 'ambientAurora' as const,
                      label: 'Cực quang viền',
                      checked: atmosphere.ambientAurora,
                    },
                    {
                      key: 'cursorRipple' as const,
                      label: 'Gợn sáng chuột',
                      checked: atmosphere.cursorRipple,
                    },
                  ].map((item) => (
                    <button
                      key={item.key}
                      type="button"
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={() =>
                        onUpdateConfig({
                          atmosphere: { ...atmosphere, [item.key]: !item.checked },
                        })
                      }
                      className={`px-1.5 py-1 rounded-xl border text-[10px] font-semibold text-center cursor-pointer transition-colors ${
                        item.checked ? activeBtn : pillBtn
                      }`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>

                <div>
                  <div className="flex items-center justify-between text-[10.5px]">
                    <span className="font-medium">Cường độ hiệu ứng</span>
                    <span className={`tabular-nums font-semibold ${mutedText}`}>
                      {Math.round(atmosphere.intensity * 100)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.25}
                    max={1}
                    step={0.05}
                    value={Math.min(1, Math.max(0.25, atmosphere.intensity))}
                    onPointerDown={(e) => e.stopPropagation()}
                    onChange={(e) =>
                      onUpdateConfig({
                        atmosphere: { ...atmosphere, intensity: Number(e.target.value) },
                      })
                    }
                    className="w-full h-1.5 accent-cyan-500 cursor-pointer"
                  />
                </div>
              </div>
            </div>

            {/* Horizon Audio Visualizer Controls */}
            <div className={`rounded-2xl border ${pad} ${cardBg} space-y-1.5`}>
              <button
                type="button"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={() =>
                  onUpdateConfig({
                    horizonAudio: { ...horizonAudio, enabled: !horizonAudio.enabled },
                  })
                }
                className="w-full flex items-center justify-between gap-2 cursor-pointer"
              >
                <span className="font-semibold flex items-center gap-1.5">
                  <Waves className="w-3.5 h-3.5 text-emerald-400" />
                  Horizon Audio Visualizer
                </span>
                <ToggleSwitch checked={horizonAudio.enabled} isLight={isLight} />
              </button>

              <div
                inert={!horizonAudio.enabled || undefined}
                className={`space-y-1.5 ${horizonAudio.enabled ? '' : 'opacity-50 pointer-events-none'}`}
              >
                <div className="grid grid-cols-3 gap-1">
                  {HORIZON_STYLES.map((st) => (
                    <button
                      key={st.id}
                      type="button"
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={() =>
                        onUpdateConfig({
                          horizonAudio: { ...horizonAudio, style: st.id },
                        })
                      }
                      className={`px-2 py-1 rounded-xl border text-[10px] font-semibold cursor-pointer transition-colors ${
                        horizonAudio.style === st.id ? activeBtn : pillBtn
                      }`}
                    >
                      {st.label}
                    </button>
                  ))}
                </div>

                <div>
                  <div className="flex items-center justify-between text-[10.5px]">
                    <span className="font-medium">Độ nổi sóng âm</span>
                    <span className={`tabular-nums font-semibold ${mutedText}`}>
                      {Math.round(horizonAudio.opacity * 100)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.2}
                    max={1}
                    step={0.05}
                    value={Math.min(1, Math.max(0.2, horizonAudio.opacity))}
                    onPointerDown={(e) => e.stopPropagation()}
                    onChange={(e) =>
                      onUpdateConfig({
                        horizonAudio: { ...horizonAudio, opacity: Number(e.target.value) },
                      })
                    }
                    className="w-full h-1.5 accent-emerald-500 cursor-pointer"
                  />
                </div>
              </div>
            </div>
          </>
        )}

        {/* ==================== TAB 3: DOCK (LIQUID DOCK & WINDOWS TASKBAR) ==================== */}
        {activeTab === 'dock' && (
          <>
            {/* Liquid Glass Dock Master + Mode + Icon Style + Toggles */}
            <div className={`rounded-2xl border ${pad} ${cardBg} space-y-2`}>
              <button
                type="button"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={() =>
                  onUpdateConfig({ dock: { ...dock, enabled: !dock.enabled } })
                }
                className="w-full flex items-center justify-between gap-2 cursor-pointer"
              >
                <span className="font-semibold flex items-center gap-1.5">
                  <PanelBottom className="w-3.5 h-3.5 text-sky-500" />
                  Liquid Glass Dock
                </span>
                <ToggleSwitch checked={dock.enabled} isLight={isLight} />
              </button>

              <div
                inert={!dock.enabled || undefined}
                className={`space-y-2 ${dock.enabled ? '' : 'opacity-50 pointer-events-none'}`}
              >
                {/* Dock Mode Selector */}
                <div className="grid grid-cols-2 gap-1">
                  {DOCK_MODES.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={() => onUpdateConfig({ dock: { ...dock, mode: m.id } })}
                      className={`px-2 py-1 rounded-xl border text-[10.5px] font-semibold cursor-pointer transition-colors ${
                        dock.mode === m.id ? activeBtn : pillBtn
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>

                {/* App Icon Style 1-Click Switcher */}
                <div className="space-y-1">
                  <div className={`text-[10px] font-semibold ${mutedText}`}>
                    Phong cách Icon ứng dụng
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    {(
                      [
                        {
                          id: 'squircle-color' as DockIconStyle,
                          label: 'Liquid Squircle',
                          swatch: 'from-sky-400 via-indigo-500 to-emerald-400',
                        },
                        {
                          id: 'crystal-mono' as DockIconStyle,
                          label: 'Tinted Crystal',
                          swatch: 'from-white/80 via-slate-200/70 to-slate-400/60',
                        },
                      ] as const
                    ).map((opt) => {
                      const active = dock.iconStyle === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={() =>
                            onUpdateConfig({ dock: { ...dock, iconStyle: opt.id } })
                          }
                          className={`px-2 py-1.5 rounded-xl border text-[10.5px] font-semibold flex items-center gap-1.5 cursor-pointer transition-colors ${
                            active ? activeBtn : pillBtn
                          }`}
                        >
                          <span
                            className={`w-4 h-4 rounded-[5px] bg-gradient-to-br ${opt.swatch} border border-white/50 shadow-inner flex-shrink-0`}
                          />
                          <span className="truncate">{opt.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Dock Behavior Toggles */}
                <div className="space-y-1 pt-0.5">
                  {[
                    {
                      key: 'magnification' as const,
                      label: 'Phóng to kiểu macOS',
                      checked: dock.magnification,
                    },
                    {
                      key: 'attentionBounce' as const,
                      label: 'Nhảy icon khi có thông báo',
                      checked: dock.attentionBounce !== false,
                    },
                    {
                      key: 'showRunningApps' as const,
                      label: 'Hiện app đang chạy',
                      checked: dock.showRunningApps,
                    },
                  ].map((item) => (
                    <button
                      key={item.key}
                      type="button"
                      aria-pressed={item.checked}
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={() =>
                        onUpdateConfig({
                          dock: { ...dock, [item.key]: !item.checked },
                        })
                      }
                      className="w-full py-0.5 flex items-center justify-between gap-2 text-left cursor-pointer"
                    >
                      <span className="text-[10.5px] font-medium truncate">{item.label}</span>
                      <ToggleSwitch checked={item.checked} isLight={isLight} accent="sky" />
                    </button>
                  ))}

                  <button
                    type="button"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={() =>
                      onUpdateConfig({
                        dock: {
                          ...dock,
                          groupWindows: !(dock.groupWindows !== false),
                        },
                      })
                    }
                    className="w-full py-0.5 flex items-center justify-between gap-2 text-left cursor-pointer"
                  >
                    <div className="min-w-0">
                      <div className="text-[10.5px] font-medium truncate">
                        Gộp cửa sổ cùng ứng dụng
                      </div>
                      <div className={`text-[10px] leading-tight truncate ${mutedText}`}>
                        {dock.groupWindows !== false
                          ? 'Gộp icon kèm bộ chọn đa cửa sổ'
                          : 'Tách riêng từng cửa sổ trên Dock'}
                      </div>
                    </div>
                    <ToggleSwitch
                      checked={dock.groupWindows !== false}
                      isLight={isLight}
                      accent="sky"
                    />
                  </button>
                </div>

                {typeof window !== 'undefined' && window.liquidAPI?.pickDockApp && (
                  <button
                    type="button"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={async () => {
                      const picked = await window.liquidAPI?.pickDockApp();
                      if (!picked) return;
                      const normPicked = picked.targetPath.trim().toLowerCase().replace(/\//g, '\\');
                      const exists = dock.pinnedItems.some(
                        (item) =>
                          item.id === picked.id ||
                          (normPicked &&
                            item.targetPath.trim().toLowerCase().replace(/\//g, '\\') === normPicked),
                      );
                      if (!exists) {
                        onUpdateConfig({
                          dock: { ...dock, pinnedItems: [...dock.pinnedItems, picked] },
                        });
                      }
                    }}
                    className={`w-full px-2.5 py-1.5 rounded-xl border text-[10.5px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition-colors ${pillBtn}`}
                  >
                    <Plus className="w-3.5 h-3.5 text-sky-500" />
                    <span>Ghim thêm ứng dụng...</span>
                  </button>
                )}
              </div>
            </div>

            {/* Windows 11 Taskbar Makeover Section */}
            <div className={`rounded-2xl border ${pad} ${cardBg} space-y-2`}>
              <div className="font-semibold flex items-center gap-1.5">
                <Monitor className="w-3.5 h-3.5 text-violet-400" />
                <span>Taskbar Windows 11 Makeover</span>
              </div>

              <button
                type="button"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={() =>
                  onUpdateConfig({
                    taskbar: { ...taskbar, hybridAutoHide: !taskbar.hybridAutoHide },
                  })
                }
                className="w-full py-0.5 flex items-center justify-between gap-2 text-left cursor-pointer"
              >
                <span className="text-[10.5px] font-medium">Tự ẩn Taskbar khi bật Dock</span>
                <ToggleSwitch checked={taskbar.hybridAutoHide} isLight={isLight} />
              </button>

              {/* Taskbar Style Selector */}
              <div className="grid grid-cols-4 gap-1">
                {TASKBAR_STYLES.map((st) => (
                  <button
                    key={st.id}
                    type="button"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={() => onUpdateConfig({ taskbar: { ...taskbar, style: st.id } })}
                    className={`px-1.5 py-1 rounded-xl border text-[10px] font-semibold cursor-pointer transition-colors ${
                      taskbar.style === st.id ? activeBtn : pillBtn
                    }`}
                  >
                    {st.label}
                  </button>
                ))}
              </div>

              {/* Center Align & Compact Search */}
              <div className="space-y-1">
                <button
                  type="button"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={() =>
                    onUpdateConfig({
                      taskbar: { ...taskbar, centerAlign: !taskbar.centerAlign },
                    })
                  }
                  className="w-full py-0.5 flex items-center justify-between gap-2 text-left cursor-pointer"
                >
                  <span className="text-[10.5px] font-medium">Căn giữa icon Taskbar</span>
                  <ToggleSwitch checked={taskbar.centerAlign} isLight={isLight} accent="sky" />
                </button>
                <button
                  type="button"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={() =>
                    onUpdateConfig({
                      taskbar: { ...taskbar, compactSearch: !taskbar.compactSearch },
                    })
                  }
                  className="w-full py-0.5 flex items-center justify-between gap-2 text-left cursor-pointer"
                >
                  <span className="text-[10.5px] font-medium">Thu gọn ô Search</span>
                  <ToggleSwitch checked={taskbar.compactSearch} isLight={isLight} accent="sky" />
                </button>
              </div>

              {/* Prominent Safe Restore Action Button */}
              <button
                type="button"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={handleRestoreTaskbarClick}
                className={`w-full px-3 py-1.5 rounded-xl border font-semibold text-[11px] flex items-center justify-center gap-1.5 cursor-pointer transition-colors ${
                  isLight
                    ? 'bg-amber-500/16 hover:bg-amber-500/26 border-amber-600/35 text-amber-950'
                    : 'bg-amber-500/18 hover:bg-amber-500/30 border-amber-400/35 text-amber-100'
                }`}
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Khôi phục Taskbar Windows gốc</span>
              </button>
            </div>
          </>
        )}

        {/* ==================== TAB 4: HỆ THỐNG (GLASS OPTICS, MONITORS, WEATHER, STARTUP) ==================== */}
        {activeTab === 'system' && (
          <>
            {/* Theme Mode Selector */}
            <div className={`rounded-2xl border ${pad} ${cardBg} flex items-center justify-between gap-2`}>
              <span className="font-semibold flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5 text-sky-500" />
                Giao diện
              </span>
              <div className="flex items-center gap-1">
                {THEME_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={() => onUpdateConfig({ themeMode: opt.id })}
                    className={`px-2.5 py-0.5 rounded-full border text-[10.5px] font-semibold cursor-pointer transition-colors ${
                      config.themeMode === opt.id ? activeBtn : pillBtn
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Windows 11 System Settings Direct Shortcut */}
            <button
              type="button"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => {
                if (window.liquidAPI?.systemControl) {
                  window.liquidAPI.systemControl('openSettings');
                }
              }}
              className={`w-full rounded-2xl border ${pad} ${cardBg} flex items-center justify-between gap-2 cursor-pointer transition-colors hover:opacity-95`}
            >
              <span className="font-semibold flex items-center gap-1.5">
                <Settings className="w-3.5 h-3.5 text-sky-400" />
                Mở Cài đặt hệ thống Windows
              </span>
              <span className="inline-flex items-center gap-1">
                <span className={`px-1.5 py-0.5 rounded-md border text-[10px] font-mono ${kbdBadge}`}>
                  Win+I
                </span>
                <ExternalLink className={`w-3 h-3 ${mutedText}`} />
              </span>
            </button>

            {/* Dynamic Island Mode */}
            <div className={`rounded-2xl border ${pad} ${cardBg} space-y-1.5`}>
              <div className="flex items-center justify-between gap-1.5">
                <button
                  type="button"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={() =>
                    onUpdateConfig({
                      islandMode: config.islandMode === 'hidden' ? 'smart' : 'hidden',
                    })
                  }
                  className="font-semibold flex items-center gap-1.5 flex-shrink-0 cursor-pointer"
                >
                  <PanelTop className="w-3.5 h-3.5 text-violet-500" />
                  <span>Dynamic Island</span>
                  <ToggleSwitch checked={config.islandMode !== 'hidden'} isLight={isLight} />
                </button>
                <div className="flex items-center gap-1 flex-wrap justify-end">
                  {ISLAND_MODE_OPTIONS.map((opt) => {
                    const active = (config.islandMode ?? 'smart') === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={() => onUpdateConfig({ islandMode: opt.id })}
                        className={`px-2 py-0.5 rounded-full border text-[10px] font-semibold cursor-pointer transition-colors ${
                          active ? activeBtn : pillBtn
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>
              <p className={`text-[10px] leading-snug ${mutedText}`}>
                {
                  (
                    ISLAND_MODE_OPTIONS.find((o) => o.id === (config.islandMode ?? 'smart')) ??
                    ISLAND_MODE_OPTIONS[0]
                  ).hint
                }
              </p>
            </div>

            {/* Glass Optics Sliders */}
            <div className={`rounded-2xl border ${pad} ${cardBg} space-y-1.5`}>
              <div className="flex items-center justify-between text-[10.5px]">
                <span className="font-medium">Độ mờ (Blur)</span>
                <span className={`tabular-nums font-semibold ${mutedText}`}>
                  {config.glassBlur}px
                </span>
              </div>
              <input
                type="range"
                min={8}
                max={36}
                step={1}
                value={config.glassBlur}
                onPointerDown={(e) => e.stopPropagation()}
                onChange={(e) => onUpdateConfig({ glassBlur: Number(e.target.value) })}
                className="w-full h-1.5 accent-sky-500 cursor-pointer"
              />

              <div className="flex items-center justify-between text-[10.5px]">
                <span className="font-medium">Khúc xạ (Refraction)</span>
                <span className={`tabular-nums font-semibold ${mutedText}`}>
                  {config.glassRefraction}
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={24}
                step={1}
                value={config.glassRefraction}
                onPointerDown={(e) => e.stopPropagation()}
                onChange={(e) => onUpdateConfig({ glassRefraction: Number(e.target.value) })}
                className="w-full h-1.5 accent-indigo-500 cursor-pointer"
              />

              <div className="flex items-center justify-between text-[10.5px]">
                <span className="font-medium">Độ đục kính (Opacity)</span>
                <span className={`tabular-nums font-semibold ${mutedText}`}>
                  {Math.round(config.glassOpacity * 100)}%
                </span>
              </div>
              <input
                type="range"
                min={0.15}
                max={0.75}
                step={0.01}
                value={config.glassOpacity}
                onPointerDown={(e) => e.stopPropagation()}
                onChange={(e) => onUpdateConfig({ glassOpacity: Number(e.target.value) })}
                className="w-full h-1.5 accent-emerald-500 cursor-pointer"
              />
            </div>

            {/* Lock Layout + 4 Layout Presets */}
            <div className={`rounded-2xl border ${pad} ${cardBg} space-y-1.5`}>
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={() => onUpdateConfig({ layoutLocked: !config.layoutLocked })}
                  className={`px-2.5 py-1 rounded-full border text-[10.5px] font-semibold flex items-center gap-1.5 cursor-pointer transition-colors ${
                    config.layoutLocked ? activeBtn : pillBtn
                  }`}
                >
                  {config.layoutLocked ? (
                    <>
                      <Lock className="w-3 h-3" />
                      <span>Đã khóa bố cục</span>
                    </>
                  ) : (
                    <>
                      <Unlock className="w-3 h-3" />
                      <span>Đang mở khóa bố cục</span>
                    </>
                  )}
                </button>
                <span className={`text-[10px] ${mutedText}`}>Bố cục nhanh</span>
              </div>
              {!config.layoutLocked && (
                <p className={`text-[10px] ${mutedText}`}>
                  Kéo widget để di chuyển. Kéo một góc để đổi kích thước.
                </p>
              )}
              <div className="grid grid-cols-4 gap-1">
                {PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={() => onResetLayout(preset.id)}
                    className={`px-1.5 py-1 rounded-xl border text-[10px] font-semibold cursor-pointer transition-colors ${pillBtn}`}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Monitor Switcher */}
            <div className={`rounded-2xl border ${pad} ${cardBg} space-y-1.5`}>
              <div className="font-semibold flex items-center gap-1.5 text-[10.5px]">
                <Monitor className="w-3.5 h-3.5 text-indigo-500" />
                <span>Màn hình hiển thị</span>
              </div>
              <div className="space-y-1">
                {displays.map((d, idx) => {
                  const isCurrent = d.id === (activeDisplay?.id ?? config.activeDisplayId);
                  return (
                    <button
                      key={d.id}
                      type="button"
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={() => onSwitchMonitor(d.id)}
                      className={`w-full px-2.5 py-1 rounded-xl border text-[10.5px] flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                        isCurrent ? activeBtn : pillBtn
                      }`}
                    >
                      <span className="truncate font-medium">
                        {d.label || `Màn hình ${idx + 1}`} {d.isPrimary ? '(Chính)' : ''}
                      </span>
                      <span className="flex items-center gap-1 tabular-nums opacity-80 flex-shrink-0">
                        {d.bounds.width}×{d.bounds.height}
                        {isCurrent && <Check className="w-3 h-3" />}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Weather City Search */}
            <div className={`rounded-2xl border ${pad} ${cardBg} space-y-1.5`}>
              <div className="flex items-center justify-between gap-2 text-[10.5px]">
                <span className="font-semibold flex items-center gap-1.5">
                  <MapPin className="w-3.5 h-3.5 text-rose-500" />
                  Thành phố thời tiết
                </span>
                <span className={`truncate max-w-[160px] ${mutedText}`}>{config.city.name}</span>
              </div>

              <div className="relative">
                <Search
                  className={`w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 ${mutedText}`}
                />
                <input
                  type="text"
                  value={cityQuery}
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    cityInputFocusedRef.current = true;
                    window.liquidAPI?.setFocusable?.('island', true);
                  }}
                  onFocus={() => {
                    cityInputFocusedRef.current = true;
                    window.liquidAPI?.setFocusable?.('island', true);
                  }}
                  onBlur={() => {
                    cityInputFocusedRef.current = false;
                    window.liquidAPI?.setFocusable?.('island', false);
                  }}
                  onChange={(e) => setCityQuery(e.target.value)}
                  placeholder="Tìm thành phố (VD: Hanoi, Tokyo)..."
                  className={`w-full h-7 pl-8 pr-2.5 rounded-xl border text-[10.5px] outline-none ${
                    isLight
                      ? 'bg-white/65 border-white/85 text-[#0F172A] placeholder:text-[#0F172A]/45'
                      : 'bg-white/10 border-white/18 text-slate-100 placeholder:text-slate-200/45'
                  }`}
                />
              </div>

              {(searching || cityResults.length > 0) && (
                <div className="space-y-1 pt-0.5">
                  {searching && (
                    <div className={`text-[10px] px-1 ${mutedText}`}>Đang tìm kiếm...</div>
                  )}
                  {cityResults.map((c, idx) => (
                    <button
                      key={`${c.name}-${c.lat}-${c.lon}-${idx}`}
                      type="button"
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={() => {
                        onSelectCity({
                          name: c.name,
                          country: c.country,
                          lat: c.lat,
                          lon: c.lon,
                        });
                        setCityQuery('');
                        setCityResults([]);
                      }}
                      className={`w-full px-2.5 py-1 rounded-xl border text-left text-[10.5px] flex items-center justify-between gap-2 cursor-pointer ${pillBtn}`}
                    >
                      <span className="truncate font-medium">
                        {c.name}
                        {c.admin1 ? `, ${c.admin1}` : ''}
                      </span>
                      <span className={`text-[10px] flex-shrink-0 ${mutedText}`}>{c.country}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Autostart Toggle */}
            <button
              type="button"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => onUpdateConfig({ autostart: !config.autostart })}
              className={`w-full rounded-2xl border ${pad} ${cardBg} flex items-center justify-between cursor-pointer`}
            >
              <span className="font-semibold flex items-center gap-1.5">
                <Power className="w-3.5 h-3.5 text-emerald-500" />
                Chạy cùng Windows
              </span>
              <ToggleSwitch checked={config.autostart} isLight={isLight} />
            </button>
          </>
        )}
      </div>
    </div>
  );
});
