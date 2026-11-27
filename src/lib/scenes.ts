import type {
  AtmosphereConfig,
  CountdownItem,
  DockMode,
  HorizonAudioConfig,
  LayoutPreset,
  SceneId,
  WidgetId,
} from './types';

export type BuiltinSceneId = Exclude<SceneId, 'custom'>;

export interface ScenePreset {
  id: BuiltinSceneId;
  name: string;
  labelVi: string;
  description: string;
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

export const SCENE_PRESETS: Record<BuiltinSceneId, ScenePreset> = {
  showcase: {
    id: 'showcase',
    name: 'Showcase',
    labelVi: 'Trưng bày',
    description: 'Full Liquid Glass Symmetric Wing layout with Living Atmosphere & Horizon Audio',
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
    description: 'Calm study workspace with Hero Clock, Pomodoro Focus & Spotify',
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
    description: 'Tactical developer telemetry, tasks & media with lightweight zero-canvas canvas budget',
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
    description: 'Minimalist Hero Clock over Living Atmosphere & ambient halo audio',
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

function formatLocalIsoDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function addLocalDays(base: Date, days: number): string {
  const d = new Date(base.getFullYear(), base.getMonth(), base.getDate() + days);
  return formatLocalIsoDate(d);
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

export const DEFAULT_COUNTDOWNS: CountdownItem[] = createDefaultCountdowns();

/**
 * Returns the whole number of local calendar days from `now` until `targetDate` (YYYY-MM-DD).
 * Positive = upcoming, 0 = today, negative = past. Returns 0 for invalid dates.
 */
export function getDaysUntil(targetDate: string, now: Date = new Date()): number {
  if (typeof targetDate !== 'string' || !targetDate.trim()) {
    return 0;
  }

  let targetMidnight: Date;
  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})/.exec(targetDate.trim());
  if (isoMatch) {
    const year = Number(isoMatch[1]);
    const month = Number(isoMatch[2]);
    const day = Number(isoMatch[3]);
    targetMidnight = new Date(year, month - 1, day);
    if (
      targetMidnight.getFullYear() !== year ||
      targetMidnight.getMonth() !== month - 1 ||
      targetMidnight.getDate() !== day
    ) {
      return 0;
    }
  } else {
    const parsed = new Date(targetDate);
    if (Number.isNaN(parsed.getTime())) {
      return 0;
    }
    targetMidnight = new Date(parsed.getFullYear(), parsed.getMonth(), parsed.getDate());
  }

  const nowMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const diffMs = targetMidnight.getTime() - nowMidnight.getTime();
  return Math.round(diffMs / 86_400_000);
}

/**
 * Returns the percentage (0..100, rounded to 1 decimal place) of the current local day elapsed.
 */
export function getDayProgressPercent(now: Date = new Date()): number {
  if (Number.isNaN(now.getTime())) {
    return 0;
  }
  const elapsedSec = now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds();
  const pct = (elapsedSec / 86_400) * 100;
  return Math.round(Math.max(0, Math.min(100, pct)) * 10) / 10;
}
