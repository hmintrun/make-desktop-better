import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import {
  getTargetCanvasFps,
  getTelemetryIntervalMs,
  resolveDockVisibilityState,
  resolveRuntimeEcoState,
} from '../src/lib/eco';
import {
  SCENE_PRESETS,
  createDefaultCountdowns,
  getDayProgressPercent,
  getDaysUntil,
} from '../src/lib/scenes';
import {
  WIDGET_IDS,
  getDefaultLayout,
  getDisplayUiScale,
  getScaledWidgetDimensions,
} from '../src/lib/layout-utils';
import { resolveCuratedAppKey } from '../src/components/dock/SquircleAppIcon';
import { SystemTrayPopover } from '../src/components/dock/SystemTrayPopover';
import { TrayOverflowPopover } from '../src/components/dock/TrayOverflowPopover';
import { LiquidGlassDock } from '../src/components/dock/LiquidGlassDock';
import { DynamicIsland } from '../src/components/island/DynamicIsland';
import { IslandView } from '../src/views/IslandView';
import { ClockWeatherWidget } from '../src/components/widgets/ClockWeatherWidget';
import { createDemoBundle } from '../src/views/DesktopView';
import type {
  DockPinnedItem,
  DockRunningWindow,
  EcoConfig,
  SystemStatusState,
  TrayIconItem,
  WeatherState,
  WidgetId,
  WidgetPosition,
} from '../src/lib/types';

afterEach(() => {
  cleanup();
});

const BASE_ECO: EcoConfig = {
  performanceMode: 'epic',
  pauseWhenOccluded: true,
  pauseOnFullscreen: true,
  autoEcoOnBattery: true,
  batteryThresholdPct: 30,
  studioEnabled: true,
};

function boxesOverlap(
  aPos: WidgetPosition,
  aSize: { width: number; height: number },
  bPos: WidgetPosition,
  bSize: { width: number; height: number },
): boolean {
  return (
    aPos.x < bPos.x + bSize.width &&
    aPos.x + aSize.width > bPos.x &&
    aPos.y < bPos.y + bSize.height &&
    aPos.y + aSize.height > bPos.y
  );
}

describe('Smart Eco Engine (src/lib/eco.ts)', () => {
  it('forces ultraLight & frozen when studioEnabled is false (master off)', () => {
    const res = resolveRuntimeEcoState(
      { ...BASE_ECO, performanceMode: 'epic', studioEnabled: false },
      { desktopOccluded: false, fullscreenActive: false, onBattery: false, batteryPercent: 100 },
    );
    expect(res).toEqual({
      effectivePerformanceMode: 'ultraLight',
      frozen: true,
      reason: 'studio-disabled',
    });
  });

  it('freezes when desktop is occluded and pauseWhenOccluded is enabled', () => {
    const frozen = resolveRuntimeEcoState(BASE_ECO, {
      desktopOccluded: true,
      fullscreenActive: false,
      onBattery: false,
      batteryPercent: 90,
    });
    expect(frozen.frozen).toBe(true);
    expect(frozen.reason).toBe('occluded');
    expect(frozen.effectivePerformanceMode).toBe('epic');

    const unfrozen = resolveRuntimeEcoState(
      { ...BASE_ECO, pauseWhenOccluded: false },
      { desktopOccluded: true, fullscreenActive: false, onBattery: false, batteryPercent: 90 },
    );
    expect(unfrozen.frozen).toBe(false);
    expect(unfrozen.reason).toBe('active');
  });

  it('freezes on fullscreen when pauseOnFullscreen is enabled and prioritizes fullscreen over occlusion', () => {
    const res = resolveRuntimeEcoState(BASE_ECO, {
      desktopOccluded: true,
      fullscreenActive: true,
      onBattery: false,
      batteryPercent: 80,
    });
    expect(res.frozen).toBe(true);
    expect(res.reason).toBe('fullscreen');

    const ignored = resolveRuntimeEcoState(
      { ...BASE_ECO, pauseOnFullscreen: false, pauseWhenOccluded: false },
      { desktopOccluded: true, fullscreenActive: true, onBattery: false, batteryPercent: 80 },
    );
    expect(ignored.frozen).toBe(false);
    expect(ignored.reason).toBe('active');
  });

  it('steps down epic -> balanced on battery above threshold and -> ultraLight at/below battery threshold', () => {
    const aboveThreshold = resolveRuntimeEcoState(BASE_ECO, {
      desktopOccluded: false,
      fullscreenActive: false,
      onBattery: true,
      batteryPercent: 65,
    });
    expect(aboveThreshold).toEqual({
      effectivePerformanceMode: 'balanced',
      frozen: false,
      reason: 'battery-saver',
    });

    const atThreshold = resolveRuntimeEcoState(BASE_ECO, {
      desktopOccluded: false,
      fullscreenActive: false,
      onBattery: true,
      batteryPercent: 30,
    });
    expect(atThreshold).toEqual({
      effectivePerformanceMode: 'ultraLight',
      frozen: false,
      reason: 'battery-low',
    });

    const belowThreshold = resolveRuntimeEcoState(
      { ...BASE_ECO, performanceMode: 'balanced' },
      { desktopOccluded: false, fullscreenActive: false, onBattery: true, batteryPercent: 18 },
    );
    expect(belowThreshold).toEqual({
      effectivePerformanceMode: 'ultraLight',
      frozen: false,
      reason: 'battery-low',
    });

    // When autoEcoOnBattery is disabled, keeps epic even on low battery
    const optOut = resolveRuntimeEcoState(
      { ...BASE_ECO, autoEcoOnBattery: false },
      { desktopOccluded: false, fullscreenActive: false, onBattery: true, batteryPercent: 15 },
    );
    expect(optOut).toEqual({
      effectivePerformanceMode: 'epic',
      frozen: false,
      reason: 'active',
    });

    // Null battery percent on battery still steps epic down to balanced gracefully
    const unknownPct = resolveRuntimeEcoState(BASE_ECO, {
      desktopOccluded: false,
      fullscreenActive: false,
      onBattery: true,
      batteryPercent: null,
    });
    expect(unknownPct.effectivePerformanceMode).toBe('balanced');
    expect(unknownPct.reason).toBe('battery-saver');
  });

  it('respects manual ultraLight override while staying unfrozen when visible', () => {
    const res = resolveRuntimeEcoState(
      { ...BASE_ECO, performanceMode: 'ultraLight' },
      { desktopOccluded: false, fullscreenActive: false, onBattery: false, batteryPercent: 100 },
    );
    expect(res).toEqual({
      effectivePerformanceMode: 'ultraLight',
      frozen: false,
      reason: 'active',
    });
  });

  it('computes exact target canvas FPS and telemetry polling intervals', () => {
    expect(getTargetCanvasFps('epic', false)).toBe(30);
    expect(getTargetCanvasFps('balanced', false)).toBe(24);
    expect(getTargetCanvasFps('ultraLight', false)).toBe(0);
    expect(getTargetCanvasFps('epic', true)).toBe(0);
    expect(getTargetCanvasFps('balanced', true)).toBe(0);
    expect(getTargetCanvasFps('ultraLight', true)).toBe(0);

    expect(getTelemetryIntervalMs('epic', false)).toBe(1000);
    expect(getTelemetryIntervalMs('balanced', false)).toBe(2000);
    expect(getTelemetryIntervalMs('ultraLight', false)).toBe(4000);
    expect(getTelemetryIntervalMs('epic', true)).toBe(10000);
    expect(getTelemetryIntervalMs('balanced', true)).toBe(10000);
    expect(getTelemetryIntervalMs('ultraLight', true)).toBe(10000);
  });

  it('resolves Dock visibility cleanly across smart, always, desktop, and hidden modes', () => {
    expect(
      resolveDockVisibilityState(
        { enabled: true, mode: 'always' },
        { dockObstructed: false, dockPeeked: true, fullscreenActive: false, studioEnabled: false },
      ),
    ).toBe('hidden');
    expect(
      resolveDockVisibilityState(
        { enabled: false, mode: 'always' },
        { dockObstructed: false, dockPeeked: true, fullscreenActive: false, studioEnabled: true },
      ),
    ).toBe('hidden');
    expect(
      resolveDockVisibilityState(
        { enabled: true, mode: 'hidden' },
        { dockObstructed: false, dockPeeked: true, fullscreenActive: false, studioEnabled: true },
      ),
    ).toBe('hidden');
    expect(
      resolveDockVisibilityState(
        { enabled: true, mode: 'always' },
        { dockObstructed: false, dockPeeked: true, fullscreenActive: true, studioEnabled: true },
      ),
    ).toBe('hidden');

    expect(
      resolveDockVisibilityState(
        { enabled: true, mode: 'always' },
        { dockObstructed: true, dockPeeked: false, fullscreenActive: false, studioEnabled: true },
      ),
    ).toBe('visible');

    expect(
      resolveDockVisibilityState(
        { enabled: true, mode: 'desktop' },
        { dockObstructed: false, dockPeeked: false, fullscreenActive: false, studioEnabled: true },
      ),
    ).toBe('visible');
    expect(
      resolveDockVisibilityState(
        { enabled: true, mode: 'desktop' },
        { dockObstructed: true, dockPeeked: false, fullscreenActive: false, studioEnabled: true },
      ),
    ).toBe('hidden');
    expect(
      resolveDockVisibilityState(
        { enabled: true, mode: 'desktop' },
        { dockObstructed: true, dockPeeked: true, fullscreenActive: false, studioEnabled: true },
      ),
    ).toBe('hidden');

    expect(
      resolveDockVisibilityState(
        { enabled: true, mode: 'smart' },
        { dockObstructed: false, dockPeeked: false, fullscreenActive: false, studioEnabled: true },
      ),
    ).toBe('visible');
    expect(
      resolveDockVisibilityState(
        { enabled: true, mode: 'smart' },
        { dockObstructed: true, dockPeeked: false, fullscreenActive: false, studioEnabled: true },
      ),
    ).toBe('tucked');
    expect(
      resolveDockVisibilityState(
        { enabled: true, mode: 'smart' },
        { dockObstructed: true, dockPeeked: true, fullscreenActive: false, studioEnabled: true },
      ),
    ).toBe('visible');
    expect(
      resolveDockVisibilityState(
        { enabled: true, mode: 'smart' },
        { dockObstructed: true, dockPeeked: true, fullscreenActive: true, studioEnabled: true },
      ),
    ).toBe('hidden');
  });
});

describe('Scene Presets & Calendar Helpers (src/lib/scenes.ts)', () => {
  it('defines complete, distinct configurations for showcase, focus, dev, and zen scenes', () => {
    expect(Object.keys(SCENE_PRESETS).sort()).toEqual(['dev', 'focus', 'showcase', 'zen']);

    expect(SCENE_PRESETS.showcase.layoutPreset).toBe('showcase');
    expect(SCENE_PRESETS.showcase.widgets).toEqual({
      heroClock: true,
      spotify: true,
      telemetry: true,
      clockWeather: true,
      studyFocus: true,
    });
    expect(SCENE_PRESETS.showcase.atmosphere.enabled).toBe(true);
    expect(SCENE_PRESETS.showcase.horizonAudio).toEqual({ enabled: true, style: 'ribbon' });
    expect(SCENE_PRESETS.showcase.dockMode).toBe('smart');

    expect(SCENE_PRESETS.focus.widgets).toEqual({
      heroClock: true,
      spotify: true,
      telemetry: false,
      clockWeather: false,
      studyFocus: true,
    });
    expect(SCENE_PRESETS.focus.atmosphere).toEqual({
      enabled: true,
      weatherParticles: false,
      ambientAurora: true,
      cursorRipple: false,
    });
    expect(SCENE_PRESETS.focus.horizonAudio.enabled).toBe(false);

    expect(SCENE_PRESETS.dev.layoutPreset).toBe('bento');
    expect(SCENE_PRESETS.dev.widgets.heroClock).toBe(false);
    expect(SCENE_PRESETS.dev.widgets.telemetry).toBe(true);
    expect(SCENE_PRESETS.dev.atmosphere.enabled).toBe(false);
    expect(SCENE_PRESETS.dev.horizonAudio.enabled).toBe(false);

    expect(SCENE_PRESETS.zen.widgets).toEqual({
      heroClock: true,
      spotify: false,
      telemetry: false,
      clockWeather: false,
      studyFocus: false,
    });
    expect(SCENE_PRESETS.zen.horizonAudio).toEqual({ enabled: true, style: 'halo' });
    expect(SCENE_PRESETS.zen.dockMode).toBe('desktop');
  });

  it('calculates getDaysUntil accurately for future, today, past, leap-day, and invalid inputs', () => {
    const now = new Date(2026, 4, 10, 15, 30, 0);
    expect(getDaysUntil('2026-05-10', now)).toBe(0);
    expect(getDaysUntil('2026-05-15', now)).toBe(5);
    expect(getDaysUntil('2026-05-03', now)).toBe(-7);
    expect(getDaysUntil('2026-06-10', now)).toBe(31);
    expect(getDaysUntil('', now)).toBe(0);
    expect(getDaysUntil('not-a-date', now)).toBe(0);
    expect(getDaysUntil('2026-02-30', now)).toBe(0);

    const defaults = createDefaultCountdowns(now);
    expect(defaults).toHaveLength(2);
    expect(getDaysUntil(defaults[0].targetDate, now)).toBe(21);
    expect(getDaysUntil(defaults[1].targetDate, now)).toBe(45);
  });

  it('calculates getDayProgressPercent across start, midday, end of day, and invalid dates', () => {
    expect(getDayProgressPercent(new Date(2026, 4, 10, 0, 0, 0))).toBe(0);
    expect(getDayProgressPercent(new Date(2026, 4, 10, 6, 0, 0))).toBe(25);
    expect(getDayProgressPercent(new Date(2026, 4, 10, 12, 0, 0))).toBe(50);
    expect(getDayProgressPercent(new Date(2026, 4, 10, 18, 0, 0))).toBe(75);
    expect(getDayProgressPercent(new Date(2026, 4, 10, 23, 59, 59))).toBe(100);
    expect(getDayProgressPercent(new Date(Number.NaN))).toBe(0);
  });
});

describe('Showcase Symmetric Wing Layout across target monitor sizes', () => {
  const RESOLUTIONS = [
    { label: '1920x1080', width: 1920, height: 1080 },
    { label: '1920x1032', width: 1920, height: 1032 },
    { label: '1280x800', width: 1280, height: 800 },
    { label: '1280x752', width: 1280, height: 752 },
  ] as const;

  it.each(RESOLUTIONS)(
    'produces 0px mirror symmetry, zero overlap, centered HeroClock, equal gaps, and safe Dock margin at $label',
    ({ width, height }) => {
      const layout = getDefaultLayout(width, height, 'showcase');
      const scale = getDisplayUiScale(width, height);
      const bottomSafe = height <= 840 ? Math.round(88 * scale) : Math.round(96 * scale);

      for (const id of WIDGET_IDS) {
        const pos = layout[id];
        const size = getScaledWidgetDimensions(id, scale);
        expect(pos.visible).toBe(true);
        expect(pos.x).toBeGreaterThanOrEqual(16);
        expect(pos.y).toBeGreaterThanOrEqual(16);
        expect(pos.x + size.width).toBeLessThanOrEqual(width - 16);
        expect(pos.y + size.height).toBeLessThanOrEqual(height - 16);
      }

      for (let i = 0; i < WIDGET_IDS.length; i += 1) {
        for (let j = i + 1; j < WIDGET_IDS.length; j += 1) {
          const idA: WidgetId = WIDGET_IDS[i];
          const idB: WidgetId = WIDGET_IDS[j];
          expect(
            boxesOverlap(
              layout[idA],
              getScaledWidgetDimensions(idA, scale),
              layout[idB],
              getScaledWidgetDimensions(idB, scale),
            ),
          ).toBe(false);
        }
      }

      const spotifySize = getScaledWidgetDimensions('spotify', scale);
      const clockSize = getScaledWidgetDimensions('clockWeather', scale);
      const heroSize = getScaledWidgetDimensions('heroClock', scale);
      const telemetrySize = getScaledWidgetDimensions('telemetry', scale);
      const studySize = getScaledWidgetDimensions('studyFocus', scale);

      // Exact 0px mirror symmetry between left and right wing margins
      const leftMargin = layout.spotify.x;
      const rightMargin = width - (layout.clockWeather.x + clockSize.width);
      expect(leftMargin).toBe(rightMargin);
      expect(layout.telemetry.x).toBe(width - (layout.studyFocus.x + studySize.width));

      // HeroClock horizontally centered
      expect(Math.abs((width - heroSize.width) / 2 - layout.heroClock.x)).toBeLessThanOrEqual(1);
      if (height <= 840) {
        expect(layout.heroClock.y).toBe(52);
      } else {
        expect(layout.heroClock.y).toBeGreaterThanOrEqual(64);
        expect(layout.heroClock.y).toBeLessThanOrEqual(76);
      }

      // Equal horizontal gaps between left wing -> HeroClock and HeroClock -> right wing
      const leftGap = layout.heroClock.x - (layout.spotify.x + spotifySize.width);
      const rightGap = layout.clockWeather.x - (layout.heroClock.x + heroSize.width);
      expect(Math.abs(leftGap - rightGap)).toBeLessThanOrEqual(1);

      // Safe bottom Dock margin respected
      expect(layout.telemetry.y + telemetrySize.height).toBeLessThanOrEqual(height - bottomSafe);
      expect(layout.studyFocus.y + studySize.height).toBeLessThanOrEqual(height - bottomSafe);
    },
  );
});

describe('Curated Squircle App Icon Resolver (resolveCuratedAppKey)', () => {
  it('matches all 10 curated apps via processName, targetPath, name, or iconKey', () => {
    expect(
      resolveCuratedAppKey({
        name: 'Visual Studio Code',
        targetPath: 'C:\\Program Files\\Microsoft VS Code\\Code.exe',
      }),
    ).toBe('code');
    expect(resolveCuratedAppKey({ iconKey: 'vscode' })).toBe('code');
    expect(resolveCuratedAppKey({ processName: 'Code - Insiders' })).toBe('code');

    expect(
      resolveCuratedAppKey({
        name: 'Google Chrome',
        targetPath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      }),
    ).toBe('chrome');

    expect(
      resolveCuratedAppKey({
        name: 'Microsoft Edge',
        processName: 'msedge',
      }),
    ).toBe('msedge');
    expect(resolveCuratedAppKey({ iconKey: 'edge' })).toBe('msedge');

    expect(
      resolveCuratedAppKey({
        name: 'Spotify',
        targetPath: '%APPDATA%\\Spotify\\Spotify.exe',
      }),
    ).toBe('spotify');

    expect(
      resolveCuratedAppKey({
        name: 'Discord',
        targetPath: '%LOCALAPPDATA%\\Discord\\Update.exe',
      }),
    ).toBe('discord');
    expect(resolveCuratedAppKey({ processName: 'DiscordCanary' })).toBe('discord');

    expect(
      resolveCuratedAppKey({
        name: 'File Explorer',
        targetPath: 'C:\\Windows\\explorer.exe',
      }),
    ).toBe('explorer');

    expect(
      resolveCuratedAppKey({
        name: 'Antigravity',
        targetPath: '%LOCALAPPDATA%\\Programs\\Antigravity\\Antigravity.exe',
      }),
    ).toBe('antigravity');

    expect(
      resolveCuratedAppKey({
        name: 'Windows Terminal',
        processName: 'WindowsTerminal',
        targetPath: 'C:\\Program Files\\WindowsApps\\wt.exe',
      }),
    ).toBe('terminal');
    expect(resolveCuratedAppKey({ processName: 'pwsh.exe' })).toBe('terminal');
    expect(resolveCuratedAppKey({ iconKey: 'wt' })).toBe('terminal');

    expect(
      resolveCuratedAppKey({
        name: 'Notion',
        targetPath: '%LOCALAPPDATA%\\Programs\\Notion\\Notion.exe',
      }),
    ).toBe('notion');

    expect(resolveCuratedAppKey({ name: 'Start', iconKey: 'start' })).toBe('start');
    expect(resolveCuratedAppKey({ processName: 'SystemSettings' })).toBe('settings');
    expect(
      resolveCuratedAppKey({
        name: 'Antigravity IDE',
        targetPath: '%LOCALAPPDATA%\\Programs\\Antigravity IDE\\Antigravity IDE.exe',
      }),
    ).toBe('antigravity-ide');
    expect(resolveCuratedAppKey({ processName: 'Antigravity IDE' })).toBe('antigravity-ide');
    expect(resolveCuratedAppKey({ iconKey: 'antigravity-ide' })).toBe('antigravity-ide');

    expect(
      resolveCuratedAppKey({
        name: 'My Custom Tool',
        processName: 'mytool',
        targetPath: 'C:\\Tools\\mytool.exe',
      }),
    ).toBeNull();
  });
});

describe('ClockWeatherWidget compactClockMode', () => {
  const SAMPLE_WEATHER: WeatherState = {
    cityName: 'Ho Chi Minh City',
    country: 'Vietnam',
    tempC: 29.4,
    feelsLikeC: 32.0,
    humidity: 72,
    windKmh: 12,
    weatherCode: 2,
    isDay: true,
    hourly: [
      { timeIso: '2026-05-10T10:00', tempC: 29.4, weatherCode: 2, isDay: true },
      { timeIso: '2026-05-10T11:00', tempC: 30.1, weatherCode: 1, isDay: true },
      { timeIso: '2026-05-10T12:00', tempC: 31.2, weatherCode: 0, isDay: true },
      { timeIso: '2026-05-10T13:00', tempC: 31.8, weatherCode: 0, isDay: true },
      { timeIso: '2026-05-10T14:00', tempC: 30.5, weatherCode: 2, isDay: true },
      { timeIso: '2026-05-10T15:00', tempC: 28.9, weatherCode: 61, isDay: true },
    ],
    updatedAt: Date.now(),
  };

  it('hides the redundant big HH:MM clock and shows 6-hour compact forecast when compactClockMode=true', () => {
    const onRefresh = vi.fn();
    const { container } = render(
      React.createElement(ClockWeatherWidget, {
        weather: SAMPLE_WEATHER,
        theme: 'light',
        onRefreshWeather: onRefresh,
        compactClockMode: true,
      }),
    );

    expect(container.querySelector('.text-\\[36px\\]')).toBeNull();
    expect(screen.getByText('Ho Chi Minh City')).toBeTruthy();
    expect(screen.getByText('29.4°')).toBeTruthy();
    expect(screen.getByText('10h')).toBeTruthy();
    expect(screen.getByText('15h')).toBeTruthy();
    expect(screen.queryByText('10:00')).toBeNull();
  });

  it('renders the full big HH:MM clock and 4-hour forecast when compactClockMode=false', () => {
    const onRefresh = vi.fn();
    const { container } = render(
      React.createElement(ClockWeatherWidget, {
        weather: SAMPLE_WEATHER,
        theme: 'dark',
        onRefreshWeather: onRefresh,
        compactClockMode: false,
      }),
    );

    const bigClock = container.querySelector('.text-\\[36px\\]');
    expect(bigClock).not.toBeNull();
    expect(bigClock?.textContent).toMatch(/^\d{2}:\d{2}\d{2}$/);
    expect(screen.getByText('29.4°')).toBeTruthy();
    expect(screen.getByText('10:00')).toBeTruthy();
    expect(screen.getByText('13:00')).toBeTruthy();
    expect(screen.queryByText('15h')).toBeNull();
  });
});

describe('SystemTrayPopover & LiquidGlassDock System Status Pill', () => {
  const SAMPLE_SYSTEM_STATUS: SystemStatusState = {
    wifiEnabled: true,
    wifiConnected: true,
    wifiSsid: 'HCMUS-AI-5G',
    wifiSignal: 92,
    ethernetConnected: false,
    bluetoothSupported: true,
    bluetoothEnabled: true,
    bluetoothConnectedCount: 1,
    bluetoothDeviceName: 'AirPods Pro',
    audioDeviceName: 'Speakers (Realtek Audio)',
    brightness: 75,
    brightnessSupported: true,
  };

  it('renders live Wi-Fi SSID, Bluetooth device, Volume & Brightness sliders, Win+A/Win+N, and 8s Taskbar peek', () => {
    const onSetVolume = vi.fn();
    const onSystemControl = vi.fn();
    const onClose = vi.fn();

    render(
      React.createElement(SystemTrayPopover, {
        systemStatus: SAMPLE_SYSTEM_STATUS,
        volume: 0.65,
        muted: false,
        theme: 'light',
        onSetVolume,
        onSystemControl,
        onClose,
      }),
    );

    expect(screen.getByText('Wi-Fi')).toBeTruthy();
    expect(screen.getByText('HCMUS-AI-5G')).toBeTruthy();
    expect(screen.getByText('92%')).toBeTruthy();
    expect(screen.getByText('Bluetooth')).toBeTruthy();
    expect(screen.getByText('AirPods Pro')).toBeTruthy();
    expect(screen.getByText('Speakers (Realtek Audio)')).toBeTruthy();

    const volSlider = screen.getByRole('slider', { name: 'Âm lượng' });
    expect(volSlider.getAttribute('aria-valuenow')).toBe('65');

    const brightSlider = screen.getByRole('slider', { name: 'Độ sáng màn hình' });
    expect(brightSlider.getAttribute('aria-valuenow')).toBe('75');

    // Wheel-adjust brightness triggers setBrightness
    fireEvent.wheel(brightSlider.parentElement!.parentElement!, { deltaY: -100 });
    expect(onSystemControl).toHaveBeenCalledWith('setBrightness', 80);

    // Quick action buttons: Win+A, Win+N, and 8s Taskbar Peek
    expect(screen.getByText('Win+A')).toBeTruthy();
    expect(screen.getByText('Win+N')).toBeTruthy();
    expect(screen.getByText('Hiện 8s')).toBeTruthy();

    fireEvent.click(screen.getByText('Khay hệ thống'));
    expect(onSystemControl).toHaveBeenCalledWith('peekTaskbar', 8000);
    expect(onClose).toHaveBeenCalled();
  });

  it('toggles SystemTrayPopover from LiquidGlassDock pill, supports wheel volume, and releases click-through cleanly on popover & context-menu close', () => {
    const demo = createDemoBundle(1280, 800);
    const onHoverInteractive = vi.fn();
    const onPopoverOpenChange = vi.fn();
    const onSetVolume = vi.fn();
    const onSystemControl = vi.fn();
    const onDockAction = vi.fn();
    const onTrayIconAction = vi.fn();
    const sampleTrayIcons: TrayIconItem[] = [
      {
        id: 'hwnd:1001:uid:1',
        hwnd: '1001',
        uId: 1,
        pid: 1001,
        processName: 'UniKeyNT',
        exePath: 'C:\\Tools\\UniKeyNT.exe',
        title: 'UniKey',
        tooltip: 'Vietnamese (Telex)',
        iconDataUrl: null,
        isPromoted: false,
        isNative: true,
        order: 0,
      },
    ];

    const { container } = render(
      React.createElement(LiquidGlassDock, {
        config: demo.config,
        dockApps: demo.dockApps,
        trayIcons: sampleTrayIcons,
        runtime: demo.runtime,
        theme: 'light',
        visibilityState: 'visible',
        systemStatus: SAMPLE_SYSTEM_STATUS,
        audio: { volume: 0.5, muted: false },
        telemetry: { batteryPercent: 88, batteryCharging: true, batteryAcOnline: true },
        onDockAction,
        onTrayIconAction,
        onUpdateDockConfig: vi.fn(),
        onApplyScene: vi.fn(),
        onSetVolume,
        onSystemControl,
        onPopoverOpenChange,
        onHoverInteractive,
      }),
    );

    // Initially non-interactive (upper 340px dockWindow passes clicks through)
    expect(onHoverInteractive).toHaveBeenLastCalledWith(false);

    const pillBtn = screen.getByRole('button', {
      name: 'Trạng thái hệ thống & Cài đặt nhanh',
    });
    expect(pillBtn.textContent).toContain('88%');
    const clock = screen.getByRole('time');
    expect(clock.children[0].textContent).toMatch(/^\d{2}:\d{2}$/);
    expect(clock.children[1].textContent).toMatch(/^\d{2}\/\d{2}\/\d{4}$/);
    expect(screen.queryByRole('group', { name: 'Công cụ Dock' })).toBeNull();

    // Clicking ^ opens rebuilt Liquid Glass TrayOverflowPopover WITHOUT raising Windows taskbar
    const overflowBtn = screen.getByRole('button', { name: 'Hiện biểu tượng ẩn của Windows' });
    fireEvent.click(overflowBtn);
    expect(onSystemControl).not.toHaveBeenCalledWith('openTrayOverflow');
    expect(screen.getByRole('dialog', { name: 'Ứng dụng chạy nền' })).toBeTruthy();
    expect(overflowBtn.getAttribute('aria-expanded')).toBe('true');
    expect(onPopoverOpenChange).toHaveBeenLastCalledWith(true);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(overflowBtn.getAttribute('aria-expanded')).toBe('false');
    expect(onPopoverOpenChange).toHaveBeenLastCalledWith(false);

    // Scroll wheel directly on System Status Pill adjusts volume by +5%
    fireEvent.wheel(pillBtn, { deltaY: -100 });
    expect(onSetVolume).toHaveBeenCalledWith(0.55, false);

    // Open SystemTrayPopover via pill click
    fireEvent.click(pillBtn);
    expect(screen.getByRole('dialog', { name: 'Điều khiển nhanh hệ thống' })).toBeTruthy();
    expect(screen.getByText('HCMUS-AI-5G')).toBeTruthy();
    expect(onPopoverOpenChange).toHaveBeenLastCalledWith(true);
    expect(onHoverInteractive).toHaveBeenLastCalledWith(true);

    // Close via Escape -> immediately releases popoverOpen and click-through interactivity
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onPopoverOpenChange).toHaveBeenLastCalledWith(false);
    expect(onHoverInteractive).toHaveBeenLastCalledWith(false);

    // Context-menu click-through safety check:
    // Right-click app icon -> hover context menu -> click action -> must release interactivity to false
    const codeBtn = screen.getByRole('button', { name: 'Visual Studio Code' });
    fireEvent.contextMenu(codeBtn);
    expect(onHoverInteractive).toHaveBeenLastCalledWith(true);

    const ctxMenu = container.querySelector('[data-dock-context-menu="true"]')!;
    expect(ctxMenu).not.toBeNull();
    fireEvent.pointerEnter(ctxMenu);
    fireEvent.click(screen.getByText('Mở cửa sổ mới'));

    expect(onDockAction).toHaveBeenCalledWith(
      'launch',
      expect.objectContaining({ exePath: 'C:\\Program Files\\Microsoft VS Code\\Code.exe' }),
    );
    expect(onHoverInteractive).toHaveBeenLastCalledWith(false);
  });
});

describe('TrayOverflowPopover interactions', () => {
  it('filters hidden vs all items, renders hover tooltips, dispatches click actions, and supports fallback menu & refresh', () => {
    const onAction = vi.fn();
    const onRefresh = vi.fn();
    const onOpenWindowsTray = vi.fn();
    const onClose = vi.fn();

    const items: TrayIconItem[] = [
      {
        id: 'hwnd:101:uid:1',
        hwnd: '101',
        uId: 1,
        pid: 4001,
        processName: 'UniKeyNT',
        exePath: 'C:\\Tools\\UniKeyNT.exe',
        title: 'UniKey',
        tooltip: 'Vietnamese (Telex)',
        iconDataUrl: null,
        isPromoted: false,
        isNative: true,
        order: 0,
      },
      {
        id: 'hwnd:202:uid:2',
        hwnd: '202',
        uId: 2,
        pid: 4002,
        processName: 'SecurityHealthSystray',
        exePath: 'C:\\Windows\\System32\\SecurityHealthSystray.exe',
        title: 'Windows Security',
        tooltip: 'Actions recommended',
        iconDataUrl: null,
        isPromoted: true,
        isNative: true,
        order: 1,
      },
      {
        id: 'fallback:C:\\Program Files\\Zalo\\Zalo.exe',
        hwnd: '0',
        uId: 0,
        pid: 4003,
        processName: 'Zalo',
        exePath: 'C:\\Program Files\\Zalo\\Zalo.exe',
        title: 'Zalo',
        tooltip: 'Zalo Desktop',
        iconDataUrl: null,
        isPromoted: false,
        isNative: false,
        order: 2,
      },
    ];

    render(
      React.createElement(TrayOverflowPopover, {
        items,
        theme: 'dark',
        onAction,
        onRefresh,
        onOpenWindowsTray,
        onClose,
      }),
    );

    const dialog = screen.getByRole('dialog', { name: 'Ứng dụng chạy nền' });
    expect(within(dialog).getByText('3')).toBeTruthy();

    // Hover shows app title & live tooltip in the footer bar
    const unikeyBtn = within(dialog).getByRole('button', { name: 'UniKey' });
    fireEvent.mouseEnter(unikeyBtn);
    expect(within(dialog).getByText('Vietnamese (Telex)')).toBeTruthy();

    // Filter to hidden icons only -> SecurityHealth (isPromoted: true) disappears
    fireEvent.click(within(dialog).getByRole('button', { name: 'Đang ẩn (2)' }));
    expect(within(dialog).queryByRole('button', { name: 'Windows Security' })).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Tất cả' }));
    expect(within(dialog).getByRole('button', { name: 'Windows Security' })).toBeTruthy();

    // Native right click dispatches rightClick with physical screen coordinates and closes popover
    fireEvent.contextMenu(unikeyBtn, { screenX: 900, screenY: 600 });
    expect(onAction).toHaveBeenCalledWith('hwnd:101:uid:1', 'rightClick', expect.any(Object));
    expect(onClose).toHaveBeenCalledTimes(1);

    // Fallback item right click opens inline mini-menu instead of closing immediately
    const zaloBtn = within(dialog).getByRole('button', { name: 'Zalo' });
    fireEvent.contextMenu(zaloBtn);
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Mở nhanh' }));
    expect(onAction).toHaveBeenCalledWith(
      'fallback:C:\\Program Files\\Zalo\\Zalo.exe',
      'doubleClick',
      undefined,
    );
    expect(onClose).toHaveBeenCalledTimes(2);

    // Refresh & explicit Windows fallback button
    fireEvent.click(within(dialog).getByRole('button', { name: 'Làm mới biểu tượng nền' }));
    expect(onRefresh).toHaveBeenCalledTimes(1);

    fireEvent.click(within(dialog).getByRole('button', { name: 'Mở khay Windows gốc' }));
    expect(onOpenWindowsTray).toHaveBeenCalledTimes(1);
  });
});

describe('DynamicIsland smooth expand -> close transition', () => {
  it('expands into Settings tab and immediately releases expanded & interactive state on X close', () => {
    const demo = createDemoBundle(1280, 800);
    const onHoverInteractive = vi.fn();
    const onExpandedChange = vi.fn();

    const baseProps = {
      media: null,
      telemetry: demo.telemetry,
      audio: demo.audio,
      pomodoro: demo.pomodoro,
      config: demo.config,
      displays: demo.displays,
      activeDisplay: demo.activeDisplay,
      theme: 'dark' as const,
      ambientColor: null,
      runtime: demo.runtime,
      onMediaAction: vi.fn(),
      onSetVolume: vi.fn(),
      onUpdatePomodoro: vi.fn(),
      onUpdateConfig: vi.fn(),
      onSwitchMonitor: vi.fn(),
      onResetLayout: vi.fn(),
      onSearchCity: vi.fn().mockResolvedValue([]),
      onSelectCity: vi.fn(),
      onToggleWidget: vi.fn(),
      onHoverInteractive,
      onExpandedChange,
    };

    const { rerender } = render(
      React.createElement(DynamicIsland, {
        ...baseProps,
        forceOpenSettingsSignal: 0,
      }),
    );

    expect(onExpandedChange).toHaveBeenLastCalledWith(false);

    // Trigger Settings Control Center expansion (460x352 state)
    rerender(
      React.createElement(DynamicIsland, {
        ...baseProps,
        forceOpenSettingsSignal: 1,
      }),
    );

    expect(onExpandedChange).toHaveBeenLastCalledWith(true);
    expect(onHoverInteractive).toHaveBeenLastCalledWith(true);

    const closeBtn = screen.getByRole('button', { name: 'Thu gọn Dynamic Island' });
    expect(closeBtn).toBeTruthy();

    // Click X close button -> collapses to compact state and immediately releases click-through
    fireEvent.click(closeBtn);
    expect(onExpandedChange).toHaveBeenLastCalledWith(false);
    expect(onHoverInteractive).toHaveBeenLastCalledWith(false);
  });
});

describe('LiquidGlassDock hover magnification', () => {
  it('magnifies a revealed dock over an occluded desktop and resets when it tucks away', () => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] });
    try {
      const demo = createDemoBundle();
      const pinnedItems = [demo.dockApps.pinned[0]];
      const config = { ...demo.config, dock: { ...demo.config.dock, pinnedItems } };
      const runtime = {
        ...demo.runtime,
        desktopOccluded: true,
        dockObstructed: true,
        dockPeeked: true,
        frozen: true,
      };
      const props = {
        config,
        dockApps: { pinned: pinnedItems, running: [] },
        runtime,
        visibilityState: resolveDockVisibilityState(config.dock, runtime),
        theme: 'dark' as const,
        onDockAction: vi.fn(),
        onUpdateDockConfig: vi.fn(),
        onHoverInteractive: vi.fn(),
      };
      const { rerender } = render(React.createElement(LiquidGlassDock, props));
      const icon = screen.getByRole<HTMLButtonElement>('button', { name: pinnedItems[0].name });
      const slot = icon.closest('[data-dock-slot-id]')!;
      vi.spyOn(slot, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 0, 40, 40));
      const hoverIcon = () => {
        fireEvent(icon, new MouseEvent('pointermove', { bubbles: true, clientX: 120 }));
        act(() => vi.advanceTimersToNextFrame());
      };

      hoverIcon();
      expect(icon.style.transform).toContain('scale(1.180)');

      const tuckedRuntime = { ...runtime, dockPeeked: false };
      rerender(React.createElement(LiquidGlassDock, {
        ...props,
        runtime: tuckedRuntime,
        visibilityState: resolveDockVisibilityState(config.dock, tuckedRuntime),
      }));
      expect(icon.style.transform).toBe('');

      rerender(React.createElement(LiquidGlassDock, {
        ...props,
        runtime: { ...runtime, effectivePerformanceMode: 'ultraLight' },
      }));
      hoverIcon();
      expect(icon.style.transform).toBe('');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('LiquidGlassDock Multi-Window Switcher, Matching Isolation, Auto-Shrink & Ungrouped Mode', () => {
  it('uses the last captured thumbnail after the window is minimized and hovered again', async () => {
    vi.useFakeTimers();
    const image = 'data:image/jpeg;base64,fixture';
    const getDockWindowPreviews = vi.fn().mockResolvedValue({ '1101': image });
    vi.stubGlobal('liquidAPI', { getDockWindowPreviews });

    try {
      const demo = createDemoBundle(1280, 800);
      const chrome: DockRunningWindow = {
        hwnd: '1101',
        pid: 2201,
        processName: 'chrome',
        exePath: 'C:\\Apps\\chrome.exe',
        title: 'HCMUS Portal - Google Chrome',
        isActive: true,
        isMinimized: false,
      };
      const props: React.ComponentProps<typeof LiquidGlassDock> = {
        config: { ...demo.config, dock: { ...demo.config.dock, pinnedItems: [] } },
        dockApps: { pinned: [], running: [chrome] },
        runtime: demo.runtime,
        visibilityState: 'visible',
        theme: 'dark',
        onDockAction: vi.fn(),
        onUpdateDockConfig: vi.fn(),
        onHoverInteractive: vi.fn(),
      };
      const { rerender } = render(React.createElement(LiquidGlassDock, props));
      fireEvent.pointerEnter(screen.getByRole('button', { name: 'Google Chrome' }));
      await act(async () => { vi.advanceTimersByTime(170); });

      const dialog = screen.getByRole('dialog', { name: 'Danh sách cửa sổ Google Chrome' });
      expect(getDockWindowPreviews).toHaveBeenCalledWith(['1101']);
      expect(dialog.querySelector('img')?.getAttribute('src')).toBe(image);

      fireEvent.keyDown(window, { key: 'Escape' });
      act(() => { vi.advanceTimersByTime(200); });
      rerender(React.createElement(LiquidGlassDock, {
        ...props,
        dockApps: { pinned: [], running: [{ ...chrome, isActive: false, isMinimized: true }] },
      }));
      fireEvent.pointerEnter(screen.getByRole('button', { name: 'Google Chrome' }));
      await act(async () => { vi.advanceTimersByTime(170); });

      const minimizedDialog = screen.getByRole('dialog', { name: 'Danh sách cửa sổ Google Chrome' });
      expect(getDockWindowPreviews).toHaveBeenCalledTimes(2);
      expect(getDockWindowPreviews).toHaveBeenLastCalledWith(['1101']);
      expect(minimizedDialog.querySelector('img')?.getAttribute('src')).toBe(image);
      expect(within(minimizedDialog).getByText('Ảnh gần nhất')).toBeTruthy();
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it('never swallows running windows whose title mentions "Chrome" or "Antigravity" into pinned Chrome/Antigravity', () => {
    const demo = createDemoBundle(1920, 1080);
    const onDockAction = vi.fn();

    const pinnedItems: DockPinnedItem[] = [
      {
        id: 'pin-chrome',
        name: 'Google Chrome',
        targetPath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        iconKey: 'chrome',
      },
      {
        id: 'pin-antigravity',
        name: 'Antigravity',
        targetPath: '%LOCALAPPDATA%\\Programs\\Antigravity\\Antigravity.exe',
        iconKey: 'antigravity',
      },
    ];

    const runningWindows: DockRunningWindow[] = [
      {
        hwnd: '9001',
        pid: 3100,
        processName: 'notepad',
        exePath: 'C:\\Windows\\System32\\notepad.exe',
        title: 'notes about Chrome & Antigravity',
        isActive: true,
        isMinimized: false,
      },
      {
        hwnd: '9002',
        pid: 3200,
        processName: 'SumatraPDF',
        exePath: 'C:\\Program Files\\SumatraPDF\\SumatraPDF.exe',
        title: 'Google Chrome Architecture in Antigravity.pdf',
        isActive: false,
        isMinimized: false,
      },
    ];

    const { container } = render(
      React.createElement(LiquidGlassDock, {
        config: {
          ...demo.config,
          dock: { ...demo.config.dock, pinnedItems, groupWindows: true, showRunningApps: true },
        },
        dockApps: { pinned: pinnedItems, running: runningWindows },
        runtime: demo.runtime,
        theme: 'dark',
        visibilityState: 'visible',
        monitorSize: { width: 1920, height: 1080 },
        onDockAction,
        onUpdateDockConfig: vi.fn(),
        onApplyScene: vi.fn(),
        onHoverInteractive: vi.fn(),
      }),
    );

    // Pinned Chrome & Antigravity must remain un-matched (not active, no running hwnd attached)
    const chromeBtn = screen.getByRole('button', { name: 'Google Chrome' });
    const agyBtn = screen.getByRole('button', { name: 'Antigravity' });
    expect(chromeBtn.querySelector('[data-active="false"]')).not.toBeNull();
    expect(agyBtn.querySelector('[data-active="false"]')).not.toBeNull();

    fireEvent.click(chromeBtn);
    expect(onDockAction).toHaveBeenLastCalledWith('activate', {
      hwnd: undefined,
      exePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      args: undefined,
    });

    fireEvent.click(agyBtn);
    expect(onDockAction).toHaveBeenLastCalledWith('activate', {
      hwnd: undefined,
      exePath: '%LOCALAPPDATA%\\Programs\\Antigravity\\Antigravity.exe',
      args: undefined,
    });

    // Notepad and SumatraPDF render as distinct extra running slots
    expect(container.querySelector('[data-dock-slot-id="run-notepad"]')).not.toBeNull();
    expect(container.querySelector('[data-dock-slot-id="run-sumatrapdf"]')).not.toBeNull();
    const notepadBtn = screen.getByRole('button', { name: 'Notepad' });
    expect(notepadBtn.querySelector('[data-active="true"]')).not.toBeNull();
  });

  it('keeps sibling installs Antigravity.exe and Antigravity IDE.exe distinct via Two-Pass exact targetPath matching', () => {
    const demo = createDemoBundle(1920, 1080);
    const onDockAction = vi.fn();

    const pinnedItems: DockPinnedItem[] = [
      {
        id: 'pin-470ee818',
        name: 'Antigravity IDE',
        targetPath: '%LOCALAPPDATA%\\Programs\\Antigravity IDE\\Antigravity IDE.exe',
      },
      {
        id: 'pin-5b45bf08',
        name: 'Antigravity',
        targetPath: '%LOCALAPPDATA%\\Programs\\antigravity\\Antigravity.exe',
      },
    ];

    const baseProps = {
      config: {
        ...demo.config,
        dock: { ...demo.config.dock, pinnedItems, groupWindows: true, showRunningApps: true },
      },
      runtime: demo.runtime,
      theme: 'dark' as const,
      visibilityState: 'visible' as const,
      monitorSize: { width: 1920, height: 1080 },
      onDockAction,
      onUpdateDockConfig: vi.fn(),
      onApplyScene: vi.fn(),
      onHoverInteractive: vi.fn(),
    };

    // Only Antigravity.exe is running -> must bind to index 1 (Antigravity), NOT index 0 (Antigravity IDE)
    const { rerender } = render(
      React.createElement(LiquidGlassDock, {
        ...baseProps,
        dockApps: {
          pinned: pinnedItems,
          running: [
            {
              hwnd: '7001',
              pid: 4100,
              processName: 'Antigravity',
              exePath: '%LOCALAPPDATA%\\Programs\\antigravity\\Antigravity.exe',
              title: 'make-desktop-better — Antigravity',
              isActive: true,
              isMinimized: false,
            },
          ],
        },
      }),
    );

    const ideBtn = screen.getByRole('button', { name: 'Antigravity IDE' });
    const agyBtn = screen.getByRole('button', { name: 'Antigravity' });
    expect(ideBtn.querySelector('[data-active="false"]')).not.toBeNull();
    expect(agyBtn.querySelector('[data-active="true"]')).not.toBeNull();
    expect(ideBtn.querySelector('[data-app-key="antigravity-ide"]')).not.toBeNull();
    expect(agyBtn.querySelector('[data-app-key="antigravity"]')).not.toBeNull();
    expect((ideBtn.querySelector('.liquid-squircle') as HTMLElement)?.style.background).not.toBe(
      (agyBtn.querySelector('.liquid-squircle') as HTMLElement)?.style.background,
    );

    fireEvent.click(ideBtn);
    expect(onDockAction).toHaveBeenLastCalledWith('activate', {
      hwnd: undefined,
      exePath: '%LOCALAPPDATA%\\Programs\\Antigravity IDE\\Antigravity IDE.exe',
      args: undefined,
    });

    fireEvent.click(agyBtn);
    expect(onDockAction).toHaveBeenLastCalledWith('activate', {
      hwnd: '7001',
      exePath: '%LOCALAPPDATA%\\Programs\\antigravity\\Antigravity.exe',
      args: undefined,
    });

    // Now both Antigravity.exe AND Antigravity IDE.exe are running -> each binds to its exact pinned slot
    rerender(
      React.createElement(LiquidGlassDock, {
        ...baseProps,
        dockApps: {
          pinned: pinnedItems,
          running: [
            {
              hwnd: '7001',
              pid: 4100,
              processName: 'Antigravity',
              exePath: '%LOCALAPPDATA%\\Programs\\antigravity\\Antigravity.exe',
              title: 'make-desktop-better — Antigravity',
              isActive: false,
              isMinimized: false,
            },
            {
              hwnd: '7002',
              pid: 4200,
              processName: 'Antigravity IDE',
              exePath:
                '%LOCALAPPDATA%\\Programs\\Antigravity IDE\\Antigravity IDE.exe',
              title: 'Research Workspace — Antigravity IDE',
              isActive: true,
              isMinimized: false,
            },
          ],
        },
      }),
    );

    onDockAction.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Antigravity IDE' }));
    expect(onDockAction).toHaveBeenLastCalledWith('activate', {
      hwnd: '7002',
      exePath: '%LOCALAPPDATA%\\Programs\\Antigravity IDE\\Antigravity IDE.exe',
      args: undefined,
    });

    fireEvent.click(screen.getByRole('button', { name: 'Antigravity' }));
    expect(onDockAction).toHaveBeenLastCalledWith('activate', {
      hwnd: '7001',
      exePath: '%LOCALAPPDATA%\\Programs\\antigravity\\Antigravity.exe',
      args: undefined,
    });
  });

  it('renders 12+ unpinned running apps cleanly (never capped at 3 or 7) and smoothly auto-shrinks icon size as slot count grows', () => {
    const demo = createDemoBundle(1920, 1080);

    const pinnedItems: DockPinnedItem[] = [
      { id: 'p-1', name: 'Antigravity', targetPath: 'C:\\Apps\\Antigravity.exe', iconKey: 'antigravity' },
      { id: 'p-2', name: 'VS Code', targetPath: 'C:\\Apps\\Code.exe', iconKey: 'code' },
      { id: 'p-3', name: 'Google Chrome', targetPath: 'C:\\Apps\\chrome.exe', iconKey: 'chrome' },
      { id: 'p-4', name: 'Discord', targetPath: 'C:\\Apps\\Discord.exe', iconKey: 'discord' },
      { id: 'p-5', name: 'Spotify', targetPath: 'C:\\Apps\\Spotify.exe', iconKey: 'spotify' },
      { id: 'p-6', name: 'File Explorer', targetPath: 'C:\\Windows\\explorer.exe', iconKey: 'explorer' },
    ];

    const extraSpecs = [
      { proc: 'WindowsTerminal', exe: 'C:\\Apps\\wt.exe', expectedName: 'Windows Terminal' },
      { proc: 'Notion', exe: 'C:\\Apps\\Notion.exe', expectedName: 'Notion' },
      { proc: 'Figma', exe: 'C:\\Apps\\Figma.exe', expectedName: 'Figma' },
      { proc: 'Obsidian', exe: 'C:\\Apps\\Obsidian.exe', expectedName: 'Obsidian' },
      { proc: 'Zalo', exe: 'C:\\Apps\\Zalo.exe', expectedName: 'Zalo' },
      { proc: 'Telegram', exe: 'C:\\Apps\\Telegram.exe', expectedName: 'Telegram' },
      { proc: 'notepad', exe: 'C:\\Windows\\System32\\notepad.exe', expectedName: 'Notepad' },
      { proc: 'Taskmgr', exe: 'C:\\Windows\\System32\\Taskmgr.exe', expectedName: 'Task Manager' },
      { proc: 'blender', exe: 'C:\\Apps\\blender.exe', expectedName: 'Blender' },
      { proc: 'postman', exe: 'C:\\Apps\\postman.exe', expectedName: 'Postman' },
      { proc: 'dbeaver', exe: 'C:\\Apps\\dbeaver.exe', expectedName: 'Dbeaver' },
      { proc: 'vlc', exe: 'C:\\Apps\\vlc.exe', expectedName: 'Vlc' },
    ];

    const twelveUnpinned: DockRunningWindow[] = extraSpecs.map((spec, idx) => ({
      hwnd: String(5000 + idx),
      pid: 6000 + idx,
      processName: spec.proc,
      exePath: spec.exe,
      title: `${spec.expectedName} Window`,
      isActive: idx === 0,
      isMinimized: false,
    }));

    const baseProps = {
      config: {
        ...demo.config,
        dock: { ...demo.config.dock, pinnedItems, groupWindows: true, showRunningApps: true },
      },
      runtime: demo.runtime,
      theme: 'light' as const,
      visibilityState: 'visible' as const,
      onDockAction: vi.fn(),
      onUpdateDockConfig: vi.fn(),
      onApplyScene: vi.fn(),
      onHoverInteractive: vi.fn(),
    };

    // Roomy 8-slot dock (6 pinned + 2 running) on 1920x1080 -> full 40px icons
    const { container, rerender } = render(
      React.createElement(LiquidGlassDock, {
        ...baseProps,
        monitorSize: { width: 1920, height: 1080 },
        dockApps: { pinned: pinnedItems, running: twelveUnpinned.slice(0, 2) },
      }),
    );

    const getFirstIconWidth = () =>
      (container.querySelector('[data-dock-slot-id="p-1"] .liquid-squircle') as HTMLElement)?.style
        .width;
    expect(getFirstIconWidth()).toBe('40px');

    // 18-slot dock (6 pinned + 12 unpinned running) on 1920x1080 -> all 12 unpinned render + auto-shrink to 32px
    rerender(
      React.createElement(LiquidGlassDock, {
        ...baseProps,
        monitorSize: { width: 1920, height: 1080 },
        dockApps: { pinned: pinnedItems, running: twelveUnpinned },
      }),
    );

    for (const spec of extraSpecs) {
      expect(screen.getByRole('button', { name: spec.expectedName })).toBeTruthy();
    }
    expect(container.querySelectorAll('[data-dock-slot-id]').length).toBe(18);
    expect(getFirstIconWidth()).toBe('32px');

    // High-density 22-slot dock (6 pinned + 16 unpinned) -> auto-shrinks further to 28px with 0 dropped apps
    const sixteenUnpinned: DockRunningWindow[] = [
      ...twelveUnpinned,
      ...[1, 2, 3, 4].map((n) => ({
        hwnd: String(5100 + n),
        pid: 6100 + n,
        processName: `tool${n}`,
        exePath: `C:\\Apps\\tool${n}.exe`,
        title: `Tool ${n}`,
        isActive: false,
        isMinimized: false,
      })),
    ];

    rerender(
      React.createElement(LiquidGlassDock, {
        ...baseProps,
        monitorSize: { width: 1920, height: 1080 },
        dockApps: { pinned: pinnedItems, running: sixteenUnpinned },
      }),
    );

    expect(container.querySelectorAll('[data-dock-slot-id]').length).toBe(22);
    expect(getFirstIconWidth()).toBe('28px');
  });

  it('supports multi-window badges (3 & 2), WindowSwitcherPopover focus/launch/close, middle-click launch, and zero click-through trap on close', () => {
    vi.useFakeTimers();
    try {
      const demo = createDemoBundle(1920, 1080);
      const onDockAction = vi.fn();
      const onHoverInteractive = vi.fn();
      const onPopoverOpenChange = vi.fn();

      const pinnedItems: DockPinnedItem[] = [
        {
          id: 'pin-chrome',
          name: 'Google Chrome',
          targetPath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
          iconKey: 'chrome',
        },
        {
          id: 'pin-code',
          name: 'VS Code',
          targetPath: 'C:\\Program Files\\Microsoft VS Code\\Code.exe',
          iconKey: 'code',
        },
      ];

      const runningWindows: DockRunningWindow[] = [
        {
          hwnd: 'c1',
          pid: 5320,
          processName: 'chrome',
          exePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
          title: 'HCMUS Portal - Google Chrome',
          isActive: true,
          isMinimized: false,
        },
        {
          hwnd: 'c2',
          pid: 5320,
          processName: 'chrome',
          exePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
          title: 'YouTube Music - Google Chrome',
          isActive: false,
          isMinimized: true,
        },
        {
          hwnd: 'c3',
          pid: 5320,
          processName: 'chrome',
          exePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
          title: 'Attention Is All You Need - PDF - Google Chrome',
          isActive: false,
          isMinimized: false,
        },
        {
          hwnd: 't1',
          pid: 9120,
          processName: 'WindowsTerminal',
          exePath: 'C:\\Program Files\\WindowsApps\\WindowsTerminal\\wt.exe',
          title: 'PowerShell 7 — ~/projects/liquid-desktop-studio',
          isActive: false,
          isMinimized: false,
        },
        {
          hwnd: 't2',
          pid: 9124,
          processName: 'WindowsTerminal',
          exePath: 'C:\\Program Files\\WindowsApps\\WindowsTerminal\\wt.exe',
          title: 'Ubuntu 24.04 WSL — nvim',
          isActive: false,
          isMinimized: false,
        },
      ];

      const { container } = render(
        React.createElement(LiquidGlassDock, {
          config: {
            ...demo.config,
            dock: { ...demo.config.dock, pinnedItems, groupWindows: true, showRunningApps: true },
          },
          dockApps: { pinned: pinnedItems, running: runningWindows },
          runtime: demo.runtime,
          theme: 'light',
          visibilityState: 'visible',
          monitorSize: { width: 1920, height: 1080 },
          onDockAction,
          onUpdateDockConfig: vi.fn(),
          onApplyScene: vi.fn(),
          onPopoverOpenChange,
          onHoverInteractive,
        }),
      );

      expect(onHoverInteractive).toHaveBeenLastCalledWith(false);

      // Multi-Window frosted count badges: 3 on Chrome, 2 on Windows Terminal + multi-dot indicators
      const chromeSlot = container.querySelector('[data-dock-slot-id="pin-chrome"]')!;
      const terminalSlot = container.querySelector('[data-dock-slot-id="run-windowsterminal"]')!;
      const chromeBtn = screen.getByRole('button', { name: 'Google Chrome (3 cửa sổ)' });
      const terminalBtn = screen.getByRole('button', { name: 'Windows Terminal (2 cửa sổ)' });

      expect(chromeBtn.textContent).toContain('3');
      expect(terminalBtn.textContent).toContain('2');
      expect(chromeSlot.querySelectorAll('.liquid-dock-indicator[data-running="true"]')).toHaveLength(1);
      expect(terminalSlot.querySelectorAll('.liquid-dock-indicator[data-running="true"]')).toHaveLength(1);

      // Middle-click (onAuxClick button: 1) spawns a brand-new window via 'launch'
      fireEvent(
        chromeBtn,
        new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 }),
      );
      expect(onDockAction).toHaveBeenLastCalledWith('launch', {
        exePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        args: undefined,
      });

      // Hover Chrome slot for 160ms dwell -> opens WindowSwitcherPopover
      const capsuleEl = container.querySelector('.liquid-dock-capsule')!.parentElement!.parentElement!;
      fireEvent.pointerEnter(capsuleEl);
      fireEvent.pointerEnter(chromeBtn);
      act(() => {
        vi.advanceTimersByTime(350);
      });

      const getLatestSwitcherDialog = () => {
        const dialogs = screen.getAllByRole('dialog', { name: 'Danh sách cửa sổ Google Chrome' });
        return dialogs[dialogs.length - 1];
      };

      const dialog = getLatestSwitcherDialog();
      expect(within(dialog).getByText('HCMUS Portal - Google Chrome')).toBeTruthy();
      expect(within(dialog).getByText('YouTube Music - Google Chrome')).toBeTruthy();
      expect(within(dialog).getByText('Attention Is All You Need - PDF - Google Chrome')).toBeTruthy();
      expect(within(dialog).getByText('Thu nhỏ')).toBeTruthy();
      expect(onPopoverOpenChange).toHaveBeenLastCalledWith(true);
      expect(onHoverInteractive).toHaveBeenLastCalledWith(true);

      // Move pointer out of Dock capsule and into WindowSwitcherPopover wrapper -> stays open & interactive
      const switcherWrapper = dialog.parentElement!;
      fireEvent.pointerLeave(chromeBtn);
      fireEvent.pointerLeave(capsuleEl);
      fireEvent.pointerEnter(switcherWrapper);
      act(() => {
        vi.advanceTimersByTime(300);
      });
      expect(getLatestSwitcherDialog()).toBeTruthy();
      expect(onHoverInteractive).toHaveBeenLastCalledWith(true);

      // Per-window '×' close button fires onDockAction('close', { hwnd }) and keeps popover open
      fireEvent.click(
        within(dialog).getByRole('button', {
          name: 'Đóng Attention Is All You Need - PDF - Google Chrome',
        }),
      );
      expect(onDockAction).toHaveBeenLastCalledWith('close', { hwnd: 'c3' });
      expect(getLatestSwitcherDialog()).toBeTruthy();

      // Clicking a specific window row fires onDockAction('focus', { hwnd }) AND releases interactivity
      fireEvent.click(within(dialog).getByText('YouTube Music - Google Chrome'));
      expect(onDockAction).toHaveBeenLastCalledWith('focus', { hwnd: 'c2' });
      expect(onPopoverOpenChange).toHaveBeenLastCalledWith(false);
      expect(onHoverInteractive).toHaveBeenLastCalledWith(false);
      act(() => {
        vi.advanceTimersByTime(220);
      });

      // Re-open via left-clicking Chrome button -> cycles window focus & opens popover
      fireEvent.pointerEnter(capsuleEl);
      fireEvent.click(chromeBtn);
      expect(onDockAction).toHaveBeenLastCalledWith('focus', { hwnd: 'c3' });
      expect(onPopoverOpenChange).toHaveBeenLastCalledWith(true);
      expect(onHoverInteractive).toHaveBeenLastCalledWith(true);

      // Move pointer up into popover and click "+ Cửa sổ mới" -> launches new window & releases interactivity
      const reopenedDialog = getLatestSwitcherDialog();
      const reopenedWrapper = reopenedDialog.parentElement!;
      fireEvent.pointerLeave(chromeBtn);
      fireEvent.pointerLeave(capsuleEl);
      fireEvent.pointerEnter(reopenedWrapper);

      fireEvent.click(within(reopenedDialog).getByText('Cửa sổ mới'));
      expect(onDockAction).toHaveBeenLastCalledWith('launch', {
        exePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        args: undefined,
      });
      expect(onPopoverOpenChange).toHaveBeenLastCalledWith(false);
      expect(onHoverInteractive).toHaveBeenLastCalledWith(false);
      act(() => {
        vi.advanceTimersByTime(220);
      });

      // Re-open, move pointer into popover, press Escape -> releases interactivity cleanly
      fireEvent.pointerEnter(capsuleEl);
      fireEvent.click(chromeBtn);
      const escWrapper = getLatestSwitcherDialog().parentElement!;
      fireEvent.pointerLeave(chromeBtn);
      fireEvent.pointerLeave(capsuleEl);
      fireEvent.pointerEnter(escWrapper);
      expect(onHoverInteractive).toHaveBeenLastCalledWith(true);

      fireEvent.keyDown(window, { key: 'Escape' });
      expect(onPopoverOpenChange).toHaveBeenLastCalledWith(false);
      expect(onHoverInteractive).toHaveBeenLastCalledWith(false);
      act(() => {
        vi.advanceTimersByTime(220);
      });

      // Re-open, leave both capsule and popover -> closes after 220ms grace and releases interactivity
      fireEvent.pointerEnter(capsuleEl);
      fireEvent.click(chromeBtn);
      const leaveWrapper = getLatestSwitcherDialog().parentElement!;
      fireEvent.pointerLeave(chromeBtn);
      fireEvent.pointerLeave(capsuleEl);
      fireEvent.pointerEnter(leaveWrapper);
      fireEvent.pointerLeave(leaveWrapper);

      act(() => {
        vi.advanceTimersByTime(240);
      });
      expect(onPopoverOpenChange).toHaveBeenLastCalledWith(false);
      expect(onHoverInteractive).toHaveBeenLastCalledWith(false);

      // Re-open, leave dock capsule, click outside (document.body pointerdown) -> closes immediately & releases interactivity
      fireEvent.pointerEnter(capsuleEl);
      fireEvent.click(chromeBtn);
      fireEvent.pointerLeave(chromeBtn);
      fireEvent.pointerLeave(capsuleEl);
      fireEvent.pointerDown(document.body);
      expect(onPopoverOpenChange).toHaveBeenLastCalledWith(false);
      expect(onHoverInteractive).toHaveBeenLastCalledWith(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('renders individual slots per window when Ungrouped Mode (groupWindows: false) is enabled', () => {
    const demo = createDemoBundle(1920, 1080);
    const onDockAction = vi.fn();

    const pinnedItems: DockPinnedItem[] = [
      {
        id: 'pin-chrome',
        name: 'Google Chrome',
        targetPath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        iconKey: 'chrome',
      },
    ];

    const runningWindows: DockRunningWindow[] = [
      {
        hwnd: 'c1',
        pid: 5320,
        processName: 'chrome',
        exePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        title: 'HCMUS Portal - Google Chrome',
        isActive: true,
        isMinimized: false,
      },
      {
        hwnd: 'c2',
        pid: 5320,
        processName: 'chrome',
        exePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        title: 'YouTube Music - Google Chrome',
        isActive: false,
        isMinimized: true,
      },
      {
        hwnd: 't1',
        pid: 9120,
        processName: 'WindowsTerminal',
        exePath: 'C:\\Program Files\\WindowsApps\\WindowsTerminal\\wt.exe',
        title: 'PowerShell 7 — ~/projects/liquid-desktop-studio',
        isActive: false,
        isMinimized: false,
      },
      {
        hwnd: 't2',
        pid: 9124,
        processName: 'WindowsTerminal',
        exePath: 'C:\\Program Files\\WindowsApps\\WindowsTerminal\\wt.exe',
        title: 'Ubuntu 24.04 WSL — nvim',
        isActive: false,
        isMinimized: false,
      },
    ];

    const { container } = render(
      React.createElement(LiquidGlassDock, {
        config: {
          ...demo.config,
          dock: { ...demo.config.dock, pinnedItems, groupWindows: false, showRunningApps: true },
        },
        dockApps: { pinned: pinnedItems, running: runningWindows },
        runtime: demo.runtime,
        theme: 'dark',
        visibilityState: 'visible',
        monitorSize: { width: 1920, height: 1080 },
        onDockAction,
        onUpdateDockConfig: vi.fn(),
        onApplyScene: vi.fn(),
        onHoverInteractive: vi.fn(),
      }),
    );

    // Pinned Chrome expands into 2 individual window slots (`pin-chrome` + `win-c2`)
    expect(container.querySelector('[data-dock-slot-id="pin-chrome"]')).not.toBeNull();
    expect(container.querySelector('[data-dock-slot-id="win-c2"]')).not.toBeNull();

    // Unpinned Windows Terminal expands into 2 individual window slots (`win-t1` + `win-t2`)
    expect(container.querySelector('[data-dock-slot-id="win-t1"]')).not.toBeNull();
    expect(container.querySelector('[data-dock-slot-id="win-t2"]')).not.toBeNull();

    const secondChromeBtn = screen.getByRole('button', {
      name: 'Google Chrome — YouTube Music - Google Chrome',
    });
    const secondTermBtn = screen.getByRole('button', {
      name: 'Windows Terminal — Ubuntu 24.04 WSL — nvim',
    });
    expect(secondChromeBtn).toBeTruthy();
    expect(secondTermBtn).toBeTruthy();

    // Clicking an individual ungrouped window slot activates that exact hwnd directly
    fireEvent.click(secondChromeBtn);
    expect(onDockAction).toHaveBeenLastCalledWith('activate', {
      hwnd: 'c2',
      exePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      args: undefined,
    });
  });

  it('never renders the 4 scene mode buttons on Dock and supports drag-and-drop app reordering (pinned, running, cross-zone pin, and Escape cancel)', () => {
    const demo = createDemoBundle(1920, 1080);
    const onDockAction = vi.fn();
    const onUpdateDockConfig = vi.fn();
    const onHoverInteractive = vi.fn();
    const onPopoverOpenChange = vi.fn();

    const pinnedItems: DockPinnedItem[] = [
      { id: 'pin-agy', name: 'Antigravity', targetPath: 'C:\\Apps\\Antigravity.exe', iconKey: 'antigravity' },
      { id: 'pin-code', name: 'VS Code', targetPath: 'C:\\Apps\\Code.exe', iconKey: 'code' },
      { id: 'pin-chrome', name: 'Google Chrome', targetPath: 'C:\\Apps\\chrome.exe', iconKey: 'chrome' },
    ];

    const runningWindows: DockRunningWindow[] = [
      {
        hwnd: 'r1',
        pid: 7100,
        processName: 'Notion',
        exePath: 'C:\\Apps\\Notion.exe',
        title: 'Notes — Notion',
        isActive: false,
        isMinimized: false,
      },
      {
        hwnd: 'r2',
        pid: 7200,
        processName: 'Figma',
        exePath: 'C:\\Apps\\Figma.exe',
        title: 'Design — Figma',
        isActive: false,
        isMinimized: false,
      },
    ];

    const { container, rerender } = render(
      React.createElement(LiquidGlassDock, {
        config: {
          ...demo.config,
          // Even if legacy config on disk still has showSceneSwitcher: true, Dock must not show scene buttons
          dock: {
            ...demo.config.dock,
            showSceneSwitcher: true,
            pinnedItems,
            groupWindows: true,
            showRunningApps: true,
          },
        },
        dockApps: { pinned: pinnedItems, running: runningWindows },
        runtime: demo.runtime,
        theme: 'dark',
        visibilityState: 'visible',
        monitorSize: { width: 1920, height: 1080 },
        onDockAction,
        onUpdateDockConfig,
        onPopoverOpenChange,
        onHoverInteractive,
      }),
    );

    // 1. 4 Scene buttons (Showcase, Focus, Dev, Zen) are absent from Dock
    expect(screen.queryByRole('group', { name: 'Chuyển Scene nhanh' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Showcase/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Zen/i })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Ghim ứng dụng mới' })).toBeNull();

    const getSlotOrder = () =>
      Array.from(container.querySelectorAll('[data-dock-slot-id]')).map((el) =>
        el.getAttribute('data-dock-slot-id'),
      );

    expect(getSlotOrder()).toEqual([
      'dock-start',
      'pin-agy',
      'pin-code',
      'pin-chrome',
      'run-notion',
      'run-figma',
    ].slice(1));

    const dispatchPointer = (
      target: Element | Window,
      type: 'pointerdown' | 'pointermove' | 'pointerup',
      clientX: number,
      clientY = 500,
    ) => {
      fireEvent(
        target,
        new MouseEvent(type, {
          bubbles: true,
          cancelable: true,
          button: 0,
          clientX,
          clientY,
        }),
      );
    };

    // 2. Dragging pin-agy right by 2 slots (+96px, since slot step = 44 + 3 = 47px) -> moves after pin-chrome
    const agyBtn = screen.getByRole('button', { name: 'Antigravity' });
    dispatchPointer(agyBtn, 'pointerdown', 100);
    dispatchPointer(window, 'pointermove', 196);

    // Live preview updates slot order during drag and locks click-through safety
    expect(getSlotOrder()).toEqual([
      'pin-code',
      'pin-chrome',
      'pin-agy',
      'run-notion',
      'run-figma',
    ]);
    expect(onHoverInteractive).toHaveBeenLastCalledWith(true);
    expect(onPopoverOpenChange).toHaveBeenLastCalledWith(true);

    dispatchPointer(window, 'pointerup', 196);
    // Synthesized click immediately after drag release must be suppressed (never launches app)
    fireEvent.click(agyBtn);
    expect(onDockAction).not.toHaveBeenCalled();

    expect(onUpdateDockConfig).toHaveBeenCalledTimes(1);
    const reorderedPinned: DockPinnedItem[] = onUpdateDockConfig.mock.calls[0][0].pinnedItems;
    expect(reorderedPinned.map((p) => p.id)).toEqual(['pin-code', 'pin-chrome', 'pin-agy']);
    expect(onHoverInteractive).toHaveBeenLastCalledWith(false);
    expect(onPopoverOpenChange).toHaveBeenLastCalledWith(false);

    // Rerender with updated pinnedItems
    rerender(
      React.createElement(LiquidGlassDock, {
        config: {
          ...demo.config,
          dock: {
            ...demo.config.dock,
            showSceneSwitcher: false,
            pinnedItems: reorderedPinned,
            groupWindows: true,
            showRunningApps: true,
          },
        },
        dockApps: { pinned: reorderedPinned, running: runningWindows },
        runtime: demo.runtime,
        theme: 'dark',
        visibilityState: 'visible',
        monitorSize: { width: 1920, height: 1080 },
        onDockAction,
        onUpdateDockConfig,
        onPopoverOpenChange,
        onHoverInteractive,
      }),
    );

    // 3. Pressing Escape mid-drag cancels reorder cleanly without persisting
    onUpdateDockConfig.mockClear();
    const codeBtn = screen.getByRole('button', { name: 'VS Code' });
    dispatchPointer(codeBtn, 'pointerdown', 100);
    dispatchPointer(window, 'pointermove', 160);
    expect(getSlotOrder()[1]).toBe('pin-code');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onUpdateDockConfig).not.toHaveBeenCalled();
    expect(getSlotOrder().slice(0, 3)).toEqual(['pin-code', 'pin-chrome', 'pin-agy']);

    // 4. Dragging unpinned running app (Figma) left within running zone swaps Figma before Notion
    const figmaBtn = screen.getByRole('button', { name: 'Figma' });
    dispatchPointer(figmaBtn, 'pointerdown', 400);
    dispatchPointer(window, 'pointermove', 350);
    dispatchPointer(window, 'pointerup', 350);
    expect(getSlotOrder()).toEqual([
      'pin-code',
      'pin-chrome',
      'pin-agy',
      'run-figma',
      'run-notion',
    ]);

    // 5. Dragging unpinned running app (Figma) across the divider into pinned zone pins it at that slot
    dispatchPointer(figmaBtn, 'pointerdown', 350);
    dispatchPointer(window, 'pointermove', 250);
    dispatchPointer(window, 'pointerup', 250);
    expect(onUpdateDockConfig).toHaveBeenCalledTimes(1);
    const newlyPinned: DockPinnedItem[] = onUpdateDockConfig.mock.calls[0][0].pinnedItems;
    expect(newlyPinned.map((p) => p.name)).toEqual([
      'VS Code',
      'Google Chrome',
      'Figma',
      'Antigravity',
    ]);
  });

  it('collapses Dynamic Island immediately when user selects "Ẩn", keeps setIgnoreMouse synced across open-settings/peek, and exposes Windows Settings from Dock SystemTrayPopover', async () => {
    const demo = createDemoBundle(1920, 1080);
    const onExpandedChange = vi.fn();
    const onHoverInteractive = vi.fn();
    let currentConfig = {
      ...demo.config,
      islandMode: 'smart' as typeof demo.config.islandMode,
    };

    const HarnessWithSignal = ({ sig }: { sig: number }) => {
      const [cfg, setCfg] = React.useState(currentConfig);
      return React.createElement(DynamicIsland, {
        media: demo.media,
        telemetry: demo.telemetry,
        audio: demo.audio,
        pomodoro: demo.pomodoro,
        config: cfg,
        displays: demo.displays,
        activeDisplay: demo.activeDisplay,
        theme: 'dark',
        ambientColor: null,
        obstructed: false,
        edgePeeked: false,
        forceOpenSettingsSignal: sig,
        runtime: demo.runtime,
        onMediaAction: vi.fn(),
        onSetVolume: vi.fn(),
        onUpdatePomodoro: vi.fn(),
        onUpdateConfig: (patch) => {
          currentConfig = { ...cfg, ...patch };
          setCfg(currentConfig);
        },
        onSwitchMonitor: vi.fn(),
        onResetLayout: vi.fn(),
        onSearchCity: async () => [],
        onSelectCity: vi.fn(),
        onToggleWidget: vi.fn(),
        onHoverInteractive,
        onExpandedChange,
      });
    };

    const islandRender = render(React.createElement(HarnessWithSignal, { sig: 0 }));
    islandRender.rerender(React.createElement(HarnessWithSignal, { sig: 1 }));

    // Navigate to Control Center -> Hệ thống tab
    const heThongBtn = Array.from(islandRender.container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Hệ thống'),
    );
    expect(heThongBtn).toBeTruthy();
    fireEvent.click(heThongBtn!);

    // Click "Ẩn" to turn off Dynamic Island -> must immediately collapse & hide Dynamic Island
    const hideBtn = Array.from(islandRender.container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Ẩn',
    );
    expect(hideBtn).toBeTruthy();
    fireEvent.click(hideBtn!);

    expect(currentConfig.islandMode).toBe('hidden');
    expect(onExpandedChange).toHaveBeenLastCalledWith(false);
    expect(onHoverInteractive).toHaveBeenLastCalledWith(false);

    // Dock SystemTrayPopover must expose a 1-click Windows Settings ('openSettings') button
    const onSystemControl = vi.fn();
    const dockRender = render(
      React.createElement(LiquidGlassDock, {
        config: demo.config,
        dockApps: { pinned: [], running: [] },
        runtime: demo.runtime,
        theme: 'dark',
        visibilityState: 'visible',
        monitorSize: { width: 1920, height: 1080 },
        onDockAction: vi.fn(),
        onUpdateDockConfig: vi.fn(),
        onSystemControl,
        onHoverInteractive: vi.fn(),
      }),
    );

    const statusPill = dockRender.container.querySelector('[data-dock-status-pill="true"]')!;
    fireEvent.click(statusPill);

    const winSettingsBtn = screen.getByRole('button', { name: /Cài đặt Windows/i });
    fireEvent.click(winSettingsBtn);
    expect(onSystemControl).toHaveBeenCalledWith('openSettings', undefined);

    // IslandView must never suppress setIgnoreMouse('island', false) behind a stale ref when open-settings fires
    let openSettingsCb: (() => void) | null = null;
    const setIgnoreMouse = vi.fn();
    (window as unknown as { liquidAPI?: unknown }).liquidAPI = {
      getInitialState: async () => ({
        config: demo.config,
        displays: demo.displays,
        activeDisplay: demo.activeDisplay,
        wallpaper: demo.wallpaper,
        media: demo.media,
        telemetry: demo.telemetry,
        audio: demo.audio,
        weather: demo.weather,
        pomodoro: demo.pomodoro,
        islandAutoHide: { obstructed: true, peeked: false },
        runtime: demo.runtime,
        dockApps: { pinned: [], running: [] },
        systemStatus: null,
      }),
      onMedia: () => () => {},
      onTelemetry: () => () => {},
      onAudioSpectrum: () => () => {},
      onProcesses: () => () => {},
      onConfig: () => () => {},
      onDisplays: () => () => {},
      onWallpaper: () => () => {},
      onWeather: () => () => {},
      onPomodoro: () => () => {},
      onIslandAutoHide: () => () => {},
      onRuntime: () => () => {},
      onDockApps: () => () => {},
      onToast: () => () => {},
      onOpenSettings: (cb: () => void) => {
        openSettingsCb = cb;
        return () => {};
      },
      setIgnoreMouse,
      setIslandExpanded: vi.fn(),
      updateConfig: async () => demo.config,
      updateWidgetPosition: async () => demo.config,
      resetLayout: async () => demo.config,
      applyScene: async () => demo.config,
      mediaAction: vi.fn(),
      setVolume: vi.fn(),
      requestProcesses: vi.fn(),
      dockAction: vi.fn(),
      pickDockApp: async () => null,
      requestDockApps: vi.fn(),
      restoreTaskbar: async () => {},
      toggleStudio: async () => true,
      toggleEco: async () => 'balanced' as const,
      switchMonitor: async () => {},
      searchCity: async () => [],
      selectCity: async () => {},
      refreshWeather: async () => {},
      updatePomodoro: vi.fn(),
      openSpotify: vi.fn(),
      openExternal: vi.fn(),
    };

    try {
      await act(async () => {
        render(React.createElement(IslandView));
      });
      setIgnoreMouse.mockClear();
      act(() => {
        openSettingsCb?.();
      });
      expect(setIgnoreMouse).toHaveBeenCalledWith('island', false);
      // Calling openSettingsCb again (even when lastInteractiveRef was already true!) must STILL re-assert setIgnoreMouse('island', false)
      setIgnoreMouse.mockClear();
      act(() => {
        openSettingsCb?.();
      });
      expect(setIgnoreMouse).toHaveBeenCalledWith('island', false);
    } finally {
      delete (window as unknown as { liquidAPI?: unknown }).liquidAPI;
    }
  });
});
