import React from 'react';
import { MotionConfig } from 'framer-motion';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const { invokeMock, listenMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  listenMock: vi.fn(),
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: invokeMock,
}));

vi.mock('@tauri-apps/api/event', () => ({
  listen: listenMock,
}));

import {
  createTauriLiquidAPI,
  initTauriLiquidAPI,
  parseDominantColorHex,
} from '../src/lib/tauri-api';
import {
  buildRustBlurredWallpaperUrl,
  clearWallpaperCache,
  usePreblurredWallpaper,
} from '../src/lib/wallpaper-cache';
import { DesktopView, createDemoBundle } from '../src/views/DesktopView';
import { IslandView } from '../src/views/IslandView';
import { DockView } from '../src/views/DockView';
import { LiquidGlassDock, type LiquidGlassDockProps } from '../src/components/dock/LiquidGlassDock';
import type { InitialStatePayload, LiquidAPI } from '../src/lib/types';

function makeInitialStatePayload(): InitialStatePayload {
  const demo = createDemoBundle(1600, 960);
  return {
    config: demo.config,
    displays: demo.displays,
    activeDisplay: demo.activeDisplay,
    wallpaper: demo.wallpaper,
    media: {
      ...demo.media,
      status: 'Paused',
      thumbnailBase64: null,
      dominantColorHex: '#d97757',
    },
    telemetry: demo.telemetry,
    audio: demo.audio,
    weather: demo.weather,
    pomodoro: {
      ...demo.pomodoro,
      running: false,
    },
    islandAutoHide: { obstructed: false, peeked: false },
    runtime: demo.runtime,
    dockApps: demo.dockApps,
    systemStatus: {
      wifiEnabled: true,
      wifiConnected: true,
      wifiSsid: 'HCMUS-5G',
      wifiSignal: 90,
      ethernetConnected: false,
      bluetoothSupported: true,
      bluetoothEnabled: true,
      bluetoothConnectedCount: 1,
      bluetoothDeviceName: 'AirPods',
      audioDeviceName: 'Speakers',
      brightness: 80,
      brightnessSupported: true,
    },
  };
}

describe('Tauri v2 Frontend Bridge (src/lib/tauri-api.ts)', () => {
  beforeEach(() => {
    invokeMock.mockReset();
    listenMock.mockReset();
    invokeMock.mockResolvedValue(undefined);
    listenMock.mockImplementation(() => Promise.resolve(() => {}));
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
    delete window.liquidAPI;
    window.location.hash = '';
  });

  afterEach(() => {
    cleanup();
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
    delete window.liquidAPI;
    window.location.hash = '';
  });

  it('detects Tauri v2 strictly via __TAURI_INTERNALS__ without clobbering an existing liquidAPI or browser preview', () => {
    // 1. Plain browser (#/preview) -> stays undefined
    expect(initTauriLiquidAPI()).toBe(false);
    expect(window.liquidAPI).toBeUndefined();

    // 2. Pre-attached window.liquidAPI stub -> never overwritten
    const existingStub = { getInitialState: vi.fn() } as unknown as LiquidAPI;
    window.liquidAPI = existingStub;
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    expect(initTauriLiquidAPI()).toBe(false);
    expect(window.liquidAPI).toBe(existingStub);

    // 3. Tauri v2 WebView -> attaches synchronously
    delete window.liquidAPI;
    expect(initTauriLiquidAPI()).toBe(true);
    const attached = window.liquidAPI as LiquidAPI | undefined;
    expect(attached).toBeDefined();
    expect(typeof attached?.reportInteractiveRects).toBe('function');
  });

  it('maps all 28 Tauri commands to exact snake_case names and argument payloads', async () => {
    const api = createTauriLiquidAPI();
    const demo = createDemoBundle(1600, 960);

    await api.getInitialState();
    expect(invokeMock).toHaveBeenLastCalledWith('get_initial_state', {});

    await api.updateConfig({ layoutLocked: true });
    expect(invokeMock).toHaveBeenLastCalledWith('update_config', {
      patch: { layoutLocked: true },
    });

    await api.updateWidgetPosition('1', 'spotify', { x: 48, y: 96, width: 486, height: 255 });
    expect(invokeMock).toHaveBeenLastCalledWith('update_widget_position', {
      displayKey: '1',
      widgetId: 'spotify',
      pos: { x: 48, y: 96, width: 486, height: 255 },
    });

    await api.resetLayout();
    expect(invokeMock).toHaveBeenLastCalledWith('reset_layout', { preset: null });

    await api.resetLayout('bento');
    expect(invokeMock).toHaveBeenLastCalledWith('reset_layout', { preset: 'bento' });

    await api.applyScene('zen');
    expect(invokeMock).toHaveBeenLastCalledWith('apply_scene', { scene: 'zen' });

    await api.getDockWindowPreviews?.(['921']);
    expect(invokeMock).toHaveBeenLastCalledWith('dock_window_previews', { hwnds: ['921'] });

    await api.pickDockApp();
    expect(invokeMock).toHaveBeenLastCalledWith('pick_dock_app', {});

    await api.restoreTaskbar();
    expect(invokeMock).toHaveBeenLastCalledWith('restore_taskbar', {});

    await api.toggleStudio();
    expect(invokeMock).toHaveBeenLastCalledWith('toggle_studio', {});

    await api.toggleEco();
    expect(invokeMock).toHaveBeenLastCalledWith('toggle_eco', {});

    await api.switchMonitor(2);
    expect(invokeMock).toHaveBeenLastCalledWith('switch_monitor', { displayId: 2 });

    await api.searchCity('Da Nang');
    expect(invokeMock).toHaveBeenLastCalledWith('search_city', { query: 'Da Nang' });

    const city = { name: 'Da Nang', country: 'Vietnam', lat: 16.0544, lon: 108.2022 };
    await api.selectCity(city);
    expect(invokeMock).toHaveBeenLastCalledWith('select_city', { city });

    await api.refreshWeather();
    expect(invokeMock).toHaveBeenLastCalledWith('refresh_weather', {});

    await api.getLyrics?.({
      title: 'Nơi Này Có Anh',
      artist: 'Sơn Tùng M-TP',
      durationSec: 260,
    });
    expect(invokeMock).toHaveBeenLastCalledWith('get_lyrics', {
      query: {
        title: 'Nơi Này Có Anh',
        artist: 'Sơn Tùng M-TP',
        album: '',
        durationSec: 260,
      },
    });

    api.mediaAction('playPause');
    expect(invokeMock).toHaveBeenLastCalledWith('media_action', {
      action: 'playPause',
      positionSec: null,
    });

    api.mediaAction('seek', 85);
    expect(invokeMock).toHaveBeenLastCalledWith('media_action', {
      action: 'seek',
      positionSec: 85,
    });

    api.setVolume(0.5);
    expect(invokeMock).toHaveBeenLastCalledWith('set_volume', { level: 0.5, mute: null });

    api.setVolume(undefined, true);
    expect(invokeMock).toHaveBeenLastCalledWith('set_volume', { level: null, mute: true });

    api.requestProcesses();
    expect(invokeMock).toHaveBeenLastCalledWith('request_processes', {});

    api.setIgnoreMouse('desktop', true);
    expect(invokeMock).toHaveBeenLastCalledWith('set_ignore_mouse', {
      windowKind: 'desktop',
      ignore: true,
    });

    api.setFocusable?.('desktop', true);
    expect(invokeMock).toHaveBeenLastCalledWith('set_focusable', {
      windowKind: 'desktop',
      focusable: true,
    });

    window.location.hash = '#/island';
    api.setIslandExpanded?.(true);
    expect(invokeMock).toHaveBeenLastCalledWith('set_island_expanded', {
      expanded: true,
      fromIsland: true,
    });

    window.location.hash = '#/dock';
    api.setIslandExpanded?.(true);
    expect(invokeMock).toHaveBeenLastCalledWith('set_island_expanded', {
      expanded: true,
      fromIsland: false,
    });

    api.setDockPopoverOpen?.(true);
    expect(invokeMock).toHaveBeenLastCalledWith('set_dock_popover_open', { open: true });

    api.dockAction('openStart');
    expect(invokeMock).toHaveBeenLastCalledWith('dock_action', {
      action: 'openStart',
      payload: null,
    });

    api.dockAction('focus', { hwnd: '9001' });
    expect(invokeMock).toHaveBeenLastCalledWith('dock_action', {
      action: 'focus',
      payload: { hwnd: '9001' },
    });

    api.requestDockApps();
    expect(invokeMock).toHaveBeenLastCalledWith('request_dock_apps', {});

    api.requestTrayIcons?.(true);
    expect(invokeMock).toHaveBeenLastCalledWith('request_tray_icons', { refresh: true });

    api.trayIconAction?.('hwnd:101:uid:1', 'rightClick', { x: 1440, y: 980 });
    expect(invokeMock).toHaveBeenLastCalledWith('tray_icon_action', {
      id: 'hwnd:101:uid:1',
      action: 'rightClick',
      screenX: 1440,
      screenY: 980,
    });

    api.systemControl?.('openWifi');
    expect(invokeMock).toHaveBeenLastCalledWith('system_control', {
      action: 'openWifi',
      value: null,
    });

    api.systemControl?.('setBrightness', 70);
    expect(invokeMock).toHaveBeenLastCalledWith('system_control', {
      action: 'setBrightness',
      value: 70,
    });

    api.requestSystemStatus?.();
    expect(invokeMock).toHaveBeenLastCalledWith('request_system_status', {});

    api.updatePomodoro(demo.pomodoro);
    expect(invokeMock).toHaveBeenLastCalledWith('update_pomodoro', { state: demo.pomodoro });

    api.openSpotify();
    expect(invokeMock).toHaveBeenLastCalledWith('open_spotify', {});

    api.openExternal('https://open.spotify.com');
    expect(invokeMock).toHaveBeenLastCalledWith('open_external', {
      url: 'https://open.spotify.com',
    });

    const rects = [{ x: 10, y: 20, width: 300, height: 200 }];
    api.reportInteractiveRects?.('desktop', rects);
    expect(invokeMock).toHaveBeenLastCalledWith('report_interactive_rects', {
      windowKind: 'desktop',
      rects,
    });

    // Fire-and-forget commands swallow rejected promises cleanly
    invokeMock.mockRejectedValueOnce(new Error('IPC closed'));
    expect(() => api.mediaAction('next')).not.toThrow();
    await Promise.resolve();
  });

  it('subscribes to all 15 canonical Tauri events and safely unlistens even when disposed before listen() resolves', async () => {
    const handlers = new Map<string, (event: { payload: unknown }) => void>();
    const unlistenSpies = new Map<string, ReturnType<typeof vi.fn>>();

    listenMock.mockImplementation((eventName: string, handler: (event: { payload: unknown }) => void) => {
      handlers.set(eventName, handler);
      const unlisten = vi.fn();
      unlistenSpies.set(eventName, unlisten);
      return Promise.resolve(unlisten);
    });

    const api = createTauriLiquidAPI();
    const received: Record<string, unknown> = {};

    const subs = [
      api.onMedia((d) => { received.media = d; }),
      api.onTelemetry((d) => { received.telemetry = d; }),
      api.onAudioSpectrum((d) => { received.audio = d; }),
      api.onProcesses((d) => { received.processes = d; }),
      api.onConfig((d) => { received.config = d; }),
      api.onDisplays((d) => { received.displays = d; }),
      api.onWallpaper((d) => { received.wallpaper = d; }),
      api.onWeather((d) => { received.weather = d; }),
      api.onPomodoro((d) => { received.pomodoro = d; }),
      api.onIslandAutoHide!((d) => { received.islandAutoHide = d; }),
      api.onRuntime((d) => { received.runtime = d; }),
      api.onDockApps((d) => { received.dockApps = d; }),
      api.onTrayIcons!((d) => { received.trayIcons = d; }),
      api.onSystemStatus!((d) => { received.systemStatus = d; }),
      api.onToast((d) => { received.toast = d; }),
      api.onOpenSettings(() => { received.openSettings = 'opened'; }),
    ];

    await Promise.resolve();

    const expectedEvents = [
      ['liquid-media-changed', 'media'],
      ['liquid-telemetry-changed', 'telemetry'],
      ['liquid-audio-spectrum', 'audio'],
      ['liquid-processes-changed', 'processes'],
      ['liquid-config-changed', 'config'],
      ['liquid-displays-changed', 'displays'],
      ['liquid-wallpaper-changed', 'wallpaper'],
      ['liquid-weather-changed', 'weather'],
      ['liquid-pomodoro-changed', 'pomodoro'],
      ['liquid-island-auto-hide', 'islandAutoHide'],
      ['liquid-runtime-changed', 'runtime'],
      ['liquid-dock-apps-changed', 'dockApps'],
      ['liquid-tray-icons-changed', 'trayIcons'],
      ['liquid-system-status', 'systemStatus'],
      ['liquid-toast-show', 'toast'],
    ] as const;

    for (const [evName, key] of expectedEvents) {
      expect(handlers.has(evName)).toBe(true);
      const sample = { tag: key };
      handlers.get(evName)!({ payload: sample });
      expect(received[key]).toEqual(sample);
    }

    expect(handlers.has('liquid-open-settings')).toBe(true);
    handlers.get('liquid-open-settings')!({ payload: { ignored: true } });
    expect(received.openSettings).toBe('opened');

    // Dispose all resolved listeners -> invokes unlisten and blocks future callbacks
    subs.forEach((fn) => fn());
    for (const unlisten of unlistenSpies.values()) {
      expect(unlisten).toHaveBeenCalledTimes(1);
    }
    received.media = null;
    handlers.get('liquid-media-changed')!({ payload: { afterDispose: true } });
    expect(received.media).toBeNull();

    // Early-unmount race condition: unsub() called BEFORE listen() resolves
    let deferredResolve!: (fn: () => void) => void;
    let capturedHandler!: (ev: { payload: unknown }) => void;
    const deferredUnlisten = vi.fn();

    listenMock.mockImplementationOnce((_ev: string, handler: (ev: { payload: unknown }) => void) => {
      capturedHandler = handler;
      return new Promise<() => void>((resolve) => {
        deferredResolve = resolve;
      });
    });

    const raceCb = vi.fn();
    const unsubEarly = api.onMedia(raceCb);

    // Unmount immediately before listen() resolves
    unsubEarly();

    // Even if Tauri dispatches an event before unlisten settles, callback must NOT fire
    capturedHandler({ payload: { stale: true } });
    expect(raceCb).not.toHaveBeenCalled();

    // As soon as listen() resolves, unlistenFn is called immediately
    deferredResolve(deferredUnlisten);
    await Promise.resolve();
    expect(deferredUnlisten).toHaveBeenCalledTimes(1);
  });

  it('handles idempotent double-unlisten, listen() rejections, and fire-and-forget IPC failures gracefully', async () => {
    const unlistenSpy = vi.fn();
    listenMock.mockResolvedValueOnce(unlistenSpy);

    const api = createTauriLiquidAPI();
    const unsub = api.onTelemetry(vi.fn());
    await Promise.resolve();

    // Calling unsubscribe multiple times only invokes Tauri's unlisten once
    unsub();
    unsub();
    expect(unlistenSpy).toHaveBeenCalledTimes(1);

    // Rejected listen() subscription must not surface an unhandled rejection
    listenMock.mockRejectedValueOnce(new Error('Tauri event bridge unavailable'));
    const unsubFailed = api.onWeather(vi.fn());
    await Promise.resolve();
    expect(() => unsubFailed()).not.toThrow();

    // Fire-and-forget invoke rejections are swallowed cleanly across control commands
    invokeMock.mockRejectedValue(new Error('Window closing'));
    expect(() => api.setIgnoreMouse('dock', false)).not.toThrow();
    expect(() => api.dockAction('openStart')).not.toThrow();
    expect(() => api.systemControl?.('openWifi')).not.toThrow();
    expect(() => api.reportInteractiveRects?.('island', [])).not.toThrow();
    await Promise.resolve();
  });
});

describe('Fast-Path Wallpaper Blur & O(1) Dominant Color', () => {
  const OriginalImage = globalThis.Image;

  afterEach(() => {
    globalThis.Image = OriginalImage;
    clearWallpaperCache();
    cleanup();
  });

  it('builds exact Rust liquid-asset preblurred URLs and ignores non-Tauri/preview URLs', () => {
    expect(
      buildRustBlurredWallpaperUrl(
        'http://liquid-asset.localhost/wallpaper/current?v=9a8b7c',
        20,
        1920,
        1080,
        'fill',
      ),
    ).toBe('http://liquid-asset.localhost/wallpaper/blurred?v=9a8b7c&blur=20&w=1920&h=1080&style=fill');

    expect(
      buildRustBlurredWallpaperUrl(
        'http://liquid-asset.localhost/wallpaper/current?v=1',
        14.4,
        1280.2,
        800,
        'fit',
        'http://liquid-asset.localhost/wallpaper/blurred?v=42',
      ),
    ).toBe('http://liquid-asset.localhost/wallpaper/blurred?v=42&blur=14.5&w=1280&h=800&style=fit');

    expect(
      buildRustBlurredWallpaperUrl('liquid-wallpaper://current?v=3', 20, 1920, 1080, 'fill'),
    ).toBeNull();
    expect(
      buildRustBlurredWallpaperUrl('data:image/png;base64,AAAA', 20, 1920, 1080, 'fill'),
    ).toBeNull();
  });

  it('preloads Rust blurred wallpaper without canvas work and falls back cleanly on image error', async () => {
    let shouldFailRustUrl = false;
    const loadedSrcs: string[] = [];

    class MockImage {
      crossOrigin = '';
      naturalWidth = 1920;
      naturalHeight = 1080;
      width = 1920;
      height = 1080;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      private _src = '';
      get src() {
        return this._src;
      }
      set src(val: string) {
        this._src = val;
        loadedSrcs.push(val);
        queueMicrotask(() => {
          if (shouldFailRustUrl && val.includes('/wallpaper/blurred')) {
            this.onerror?.();
          } else {
            this.onload?.();
          }
        });
      }
    }

    globalThis.Image = MockImage as unknown as typeof Image;

    function Probe({ url }: { url: string }) {
      const resolved = usePreblurredWallpaper(url, 20, 1920, 1080, 'fill');
      return React.createElement('div', { 'data-testid': 'resolved-wp' }, resolved ?? 'none');
    }

    const { rerender } = render(
      React.createElement(Probe, {
        url: 'http://liquid-asset.localhost/wallpaper/current?v=abc',
      }),
    );

    await waitFor(() => {
      expect(screen.getByTestId('resolved-wp').textContent).toBe(
        'http://liquid-asset.localhost/wallpaper/blurred?v=abc&blur=20&w=1920&h=1080&style=fill',
      );
    });

    // Simulate Rust blurred endpoint error -> falls back to original/canvas path
    clearWallpaperCache();
    shouldFailRustUrl = true;
    rerender(
      React.createElement(Probe, {
        url: 'http://liquid-asset.localhost/wallpaper/current?v=fallback1',
      }),
    );

    await waitFor(() => {
      expect(screen.getByTestId('resolved-wp').textContent).toBe(
        'http://liquid-asset.localhost/wallpaper/current?v=fallback1',
      );
    });
    expect(loadedSrcs.some((s) => s.includes('/wallpaper/blurred?v=fallback1'))).toBe(true);
  });

  it('parses valid Rust #rrggbb dominantColorHex in O(1) and rejects malformed values', () => {
    const parsed = parseDominantColorHex('#D97757');
    expect(parsed).toEqual({
      hex: '#d97757',
      rgb: 'rgb(217, 119, 87)',
      hsl: { h: 15, s: 63, l: 60 },
    });

    expect(parseDominantColorHex(null)).toBeNull();
    expect(parseDominantColorHex(undefined)).toBeNull();
    expect(parseDominantColorHex('')).toBeNull();
    expect(parseDominantColorHex('rgb(10,20,30)')).toBeNull();
    expect(parseDominantColorHex('#12345')).toBeNull();
    expect(parseDominantColorHex('#zzzzzz')).toBeNull();
  });
});

describe('WebView2 Interactive Hit-Test Rect Reporting across Views', () => {
  afterEach(() => {
    cleanup();
    delete window.liquidAPI;
  });

  it('resizes and moves desktop widgets, reports their hit areas, and respects layout lock', async () => {
    const initial = makeInitialStatePayload();
    const layout = initial.config.layoutsByDisplay[String(initial.activeDisplay.id)];
    layout.spotify = { x: 101, y: 119, width: 510, height: 310, visible: true };
    let configCb: ((cfg: InitialStatePayload['config']) => void) | null = null;
    let runtimeCb: ((rt: InitialStatePayload['runtime']) => void) | null = null;
    const reportRectsMock = vi.fn();
    const updateWidgetPosition = vi.fn().mockResolvedValue(initial.config);

    window.liquidAPI = {
      ...createTauriLiquidAPI(),
      getInitialState: vi.fn().mockResolvedValue(initial),
      onConfig: (cb) => {
        configCb = cb;
        return () => {};
      },
      onRuntime: (cb) => {
        runtimeCb = cb;
        return () => {};
      },
      onMedia: () => () => {},
      onTelemetry: () => () => {},
      onAudioSpectrum: () => () => {},
      onProcesses: () => () => {},
      onDisplays: () => () => {},
      onWallpaper: () => () => {},
      onWeather: () => () => {},
      onPomodoro: () => () => {},
      onToast: () => () => {},
      onOpenSettings: () => () => {},
      onDockApps: () => () => {},
      reportInteractiveRects: reportRectsMock,
      updateWidgetPosition,
      setIgnoreMouse: vi.fn(),
      setFocusable: vi.fn(),
    };

    const { container } = render(
      React.createElement(
        MotionConfig,
        { reducedMotion: 'always' },
        React.createElement(DesktopView),
      ),
    );

    await waitFor(() => {
      expect(reportRectsMock.mock.calls.at(-1)?.[1][0]).toEqual({
        x: 95,
        y: 113,
        width: 522,
        height: 322,
      });
    });

    // All 5 widgets are visible in showcase layout -> 5 rects reported
    const lastDesktopCall = reportRectsMock.mock.calls.at(-1)!;
    expect(lastDesktopCall[0]).toBe('desktop');
    expect(lastDesktopCall[1]).toHaveLength(5);

    const widget = container.querySelector<HTMLDivElement>('[data-widget-id="spotify"]')!;
    const handle = widget.querySelector('[data-resize-corner="bottom-right"]')!;
    const desktop = container.firstElementChild!;
    widget.setPointerCapture = vi.fn();
    widget.hasPointerCapture = () => true;
    widget.releasePointerCapture = vi.fn();
    const sendPointer = (target: Element, type: string, clientX: number, clientY: number) => {
      const event = new MouseEvent(type, { bubbles: true, clientX, clientY, button: 0 });
      Object.defineProperty(event, 'pointerId', { value: 1 });
      fireEvent(target, event);
    };

    sendPointer(handle, 'pointerdown', 608, 426);
    sendPointer(desktop, 'pointermove', 631, 457);
    expect(widget.style.width).toBe('533px');
    expect(widget.style.height).toBe('341px');
    expect(reportRectsMock.mock.calls.at(-1)?.[1]).toHaveLength(1);
    sendPointer(desktop, 'pointerup', 631, 457);
    expect(updateWidgetPosition).toHaveBeenLastCalledWith('1', 'spotify', {
      x: 101,
      y: 119,
      width: 533,
      height: 341,
    });
    expect(reportRectsMock.mock.calls.at(-1)?.[1][0]).toEqual({
      x: 95,
      y: 113,
      width: 545,
      height: 353,
    });

    sendPointer(widget, 'pointerdown', 140, 161);
    sendPointer(widget, 'pointermove', 179, 190);
    sendPointer(widget, 'pointercancel', 179, 190);
    expect(widget.style.left).toBe('101px');
    expect(updateWidgetPosition).toHaveBeenCalledTimes(1);
    sendPointer(widget, 'pointerdown', 140, 161);
    sendPointer(widget, 'pointerup', 179, 190);
    expect(updateWidgetPosition).toHaveBeenLastCalledWith('1', 'spotify', { x: 140, y: 148 });

    act(() => configCb?.({ ...initial.config, layoutLocked: true }));
    expect(widget.querySelector('[data-resize-corner]')).toBeNull();
    sendPointer(widget, 'pointerdown', 140, 161);
    sendPointer(widget, 'pointerup', 179, 190);
    expect(updateWidgetPosition).toHaveBeenCalledTimes(2);

    // Focusing the StudyFocus todo input reports full viewport rect
    const todoInput = screen.getByRole('textbox');
    fireEvent.focus(todoInput);
    await waitFor(() => {
      const call = reportRectsMock.mock.calls.at(-1)!;
      expect(call[1]).toEqual([
        {
          x: 0,
          y: 0,
          width: window.innerWidth || 1600,
          height: window.innerHeight || 960,
        },
      ]);
    });

    // Turning Studio off reports []
    act(() => {
      runtimeCb?.({ ...initial.runtime, studioEnabled: false });
      configCb?.({ ...initial.config, eco: { ...initial.config.eco, studioEnabled: false } });
    });
    await waitFor(() => {
      expect(reportRectsMock.mock.calls.at(-1)).toEqual(['desktop', []]);
    });
  });

  it('reports pill rect, expanded full-viewport rect, and hidden/obstructed empty rects in IslandView', async () => {
    const initial = makeInitialStatePayload();
    let autoHideCb: ((s: { obstructed: boolean; peeked: boolean }) => void) | null = null;
    let openSettingsCb: (() => void) | null = null;
    const reportRectsMock = vi.fn();

    window.liquidAPI = {
      ...createTauriLiquidAPI(),
      getInitialState: vi.fn().mockResolvedValue(initial),
      onMedia: () => () => {},
      onTelemetry: () => () => {},
      onAudioSpectrum: () => () => {},
      onConfig: () => () => {},
      onDisplays: () => () => {},
      onWallpaper: () => () => {},
      onPomodoro: () => () => {},
      onRuntime: () => () => {},
      onToast: () => () => {},
      onIslandAutoHide: (cb) => {
        autoHideCb = cb;
        return () => {};
      },
      onOpenSettings: (cb) => {
        openSettingsCb = cb;
        return () => {};
      },
      reportInteractiveRects: reportRectsMock,
      setIgnoreMouse: vi.fn(),
      setIslandExpanded: vi.fn(),
    };

    render(React.createElement(IslandView));

    await waitFor(() => {
      expect(reportRectsMock).toHaveBeenCalled();
    });
    expect(reportRectsMock.mock.calls.at(-1)?.[0]).toBe('island');
    expect(reportRectsMock.mock.calls.at(-1)?.[1]).toHaveLength(1);

    // Obstructed & not peeked -> []
    act(() => {
      autoHideCb?.({ obstructed: true, peeked: false });
    });
    await waitFor(() => {
      expect(reportRectsMock.mock.calls.at(-1)).toEqual(['island', []]);
    });

    // Opening settings expands Dynamic Island -> full viewport rect
    act(() => {
      openSettingsCb?.();
    });
    await waitFor(() => {
      const rects = reportRectsMock.mock.calls.at(-1)?.[1];
      expect(rects).toEqual([
        {
          x: 0,
          y: 0,
          width: window.innerWidth || 520,
          height: window.innerHeight || 380,
        },
      ]);
    });
  });

  it('reports dock bar rect, open popover rect, and fullscreen/tucked empty rects in DockView', async () => {
    const initial = makeInitialStatePayload();
    let runtimeCb: ((rt: InitialStatePayload['runtime']) => void) | null = null;
    const reportRectsMock = vi.fn();

    window.liquidAPI = {
      ...createTauriLiquidAPI(),
      getInitialState: vi.fn().mockResolvedValue(initial),
      onConfig: () => () => {},
      onDisplays: () => () => {},
      onWallpaper: () => () => {},
      onRuntime: (cb) => {
        runtimeCb = cb;
        return () => {};
      },
      onDockApps: () => () => {},
      onTrayIcons: () => () => {},
      onTelemetry: () => () => {},
      onAudioSpectrum: () => () => {},
      onSystemStatus: () => () => {},
      requestDockApps: vi.fn(),
      requestTrayIcons: vi.fn(),
      trayIconAction: vi.fn(),
      systemControl: vi.fn(),
      requestSystemStatus: vi.fn(),
      setIgnoreMouse: vi.fn(),
      setDockPopoverOpen: vi.fn(),
      reportInteractiveRects: reportRectsMock,
    };

    render(React.createElement(DockView));

    await waitFor(() => {
      expect(reportRectsMock).toHaveBeenCalled();
    });
    expect(reportRectsMock.mock.calls.at(-1)?.[0]).toBe('dock');
    expect(reportRectsMock.mock.calls.at(-1)?.[1]).toHaveLength(1);

    // Click ^ -> opens TrayOverflowPopover -> reports [dockBarRect, overflowPopoverRect] without peeking taskbar
    const overflowBtn = await screen.findByRole('button', {
      name: 'Hiện biểu tượng ẩn của Windows',
    });
    fireEvent.click(overflowBtn);
    await waitFor(() => {
      expect(reportRectsMock.mock.calls.at(-1)?.[1]).toHaveLength(2);
    });
    expect(window.liquidAPI.systemControl).not.toHaveBeenCalled();

    // Click System Status Pill -> opens SystemTrayPopover -> reports [dockBarRect, popoverRect]
    const pillBtn = await screen.findByRole('button', {
      name: 'Trạng thái hệ thống & Cài đặt nhanh',
    });
    fireEvent.click(pillBtn);
    await waitFor(() => {
      expect(reportRectsMock.mock.calls.at(-1)?.[1]).toHaveLength(2);
    });

    // Obstructed & not peeked in smart mode -> []
    act(() => {
      runtimeCb?.({ ...initial.runtime, dockObstructed: true, dockPeeked: false });
    });
    await waitFor(() => {
      expect(reportRectsMock.mock.calls.at(-1)).toEqual(['dock', []]);
    });
  });
});

describe('Dock app attention', () => {
  afterEach(cleanup);

  it('shows Windows notifications until the last one is removed or acknowledged', () => {
    const { config, runtime } = makeInitialStatePayload();
    const discord = {
      hwnd: '1',
      pid: 1,
      processName: 'Discord',
      exePath: 'Discord.exe',
      title: 'Discord',
      isActive: false,
      isMinimized: true,
    };
    const zalo = { id: 'zalo', name: 'Zalo', targetPath: 'Zalo.exe' };
    const notifications = [
      { id: 10, appId: 'com.vng.zalo', appName: '' },
      { id: 11, appId: 'com.vng.zalo', appName: '' },
      { id: 12, appId: 'com.squirrel.Discord.Discord', appName: 'Discord' },
    ];
    const onDockAction = vi.fn();
    const props: LiquidGlassDockProps = {
      config: { ...config, dock: { ...config.dock, pinnedItems: [zalo], showRunningApps: true } },
      runtime: { ...runtime, effectivePerformanceMode: 'balanced', frozen: false },
      dockApps: { pinned: [], running: [discord], notifications },
      visibilityState: 'visible',
      theme: 'dark',
      onDockAction,
      onUpdateDockConfig: vi.fn(),
      onHoverInteractive: vi.fn(),
    };
    const { rerender } = render(React.createElement(LiquidGlassDock, props));
    const attention = (name: RegExp) =>
      screen
        .getByRole('button', { name })
        .querySelector('.liquid-dock-icon-art')
        ?.getAttribute('data-attention');
    const update = (next: typeof notifications) =>
      rerender(
        React.createElement(LiquidGlassDock, {
          ...props,
          dockApps: { ...props.dockApps, notifications: next },
        }),
      );

    expect(attention(/^Zalo/i)).toBe('bounce');
    expect(attention(/^Discord/i)).toBe('bounce');
    update(notifications.slice(1));
    expect(attention(/^Zalo/i)).toBe('bounce');
    update(notifications.slice(2));
    expect(attention(/^Zalo/i)).toBeNull();
    expect(attention(/^Discord/i)).toBe('bounce');

    fireEvent.click(screen.getByRole('button', { name: /^Discord/i }));
    expect(onDockAction).toHaveBeenCalledWith('activate', expect.objectContaining({ hwnd: '1' }));
    update(notifications.slice(2));
    expect(attention(/^Discord/i)).toBeNull();
    update([...notifications.slice(2), { ...notifications[2], id: 13 }]);
    expect(attention(/^Discord/i)).toBe('bounce');
  });

  it('opens the window requesting attention and only dismisses the acknowledged notification', () => {
    const { config, runtime } = makeInitialStatePayload();
    const discord = {
      hwnd: '1', pid: 1, processName: 'Discord', exePath: 'Discord.exe',
      title: 'Discord', isActive: false, isMinimized: false,
    };
    const requestingWindow = { ...discord, hwnd: '2', isMinimized: true, attentionToken: 41 };
    const onDockAction = vi.fn();
    const props: LiquidGlassDockProps = {
      config: { ...config, dock: { ...config.dock, pinnedItems: [], groupWindows: true } },
      runtime: { ...runtime, effectivePerformanceMode: 'balanced', frozen: false },
      dockApps: { pinned: [], running: [discord, requestingWindow] },
      visibilityState: 'visible',
      theme: 'dark',
      onDockAction,
      onUpdateDockConfig: vi.fn(),
      onHoverInteractive: vi.fn(),
    };
    const { rerender } = render(React.createElement(LiquidGlassDock, props));
    const appName = /^Discord \(2 cửa sổ\)/i;
    const attention = () => screen.getByRole('button', { name: appName })
      .querySelector('.liquid-dock-icon-art')?.getAttribute('data-attention');

    expect(attention()).toBe('bounce');
    fireEvent.click(screen.getByRole('button', { name: appName }));
    expect(onDockAction).toHaveBeenCalledOnce();
    expect(onDockAction).toHaveBeenCalledWith('focus', { hwnd: '2', acknowledgeAttention: [41] });
    expect(attention()).toBeNull();

    rerender(React.createElement(LiquidGlassDock, {
      ...props,
      dockApps: { pinned: [], running: [discord, { ...requestingWindow }] },
    }));
    expect(attention()).toBeNull();

    const newNotification = {
      ...props,
      dockApps: { pinned: [], running: [discord, { ...requestingWindow, attentionToken: 42 }] },
    };
    rerender(React.createElement(LiquidGlassDock, newNotification));
    expect(attention()).toBe('bounce');

    rerender(
      React.createElement(LiquidGlassDock, {
        ...newNotification,
        runtime: { ...props.runtime, effectivePerformanceMode: 'ultraLight', frozen: true },
      }),
    );
    expect(attention()).toBe('bounce');

    rerender(React.createElement(LiquidGlassDock, {
      ...newNotification,
      config: { ...props.config, dock: { ...props.config.dock, attentionBounce: false } },
    }));
    expect(attention()).toBe('still');
  });
});
