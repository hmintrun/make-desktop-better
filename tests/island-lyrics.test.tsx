import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  COMPACT_LYRIC_MAX_WIDTH,
  COMPACT_LYRIC_MIN_WIDTH,
  DynamicIsland,
  computeCompactLyricPillWidth,
  computeLyricLineProgress,
} from '../src/components/island/DynamicIsland';
import { IslandView } from '../src/views/IslandView';
import { createDemoBundle } from '../src/lib/demo-data';
import type {
  AudioSpectrumState,
  InitialStatePayload,
  LiquidAPI,
  LyricLine,
  LyricsPayload,
  MediaState,
  WorkspaceRuntimeState,
} from '../src/lib/types';

function makePlayingMedia(overrides: Partial<MediaState> = {}, now = Date.now()): MediaState {
  return {
    sourceApp: 'Spotify.exe',
    isSpotify: true,
    title: 'Midnight Sky Test Track',
    artist: 'Liquid Artist',
    album: 'macOS Island Sessions',
    status: 'Playing',
    positionSec: 5.0,
    durationSec: 210,
    thumbnailBase64: null,
    dominantColorHex: '#38bdf8',
    updatedAt: now,
    ...overrides,
  };
}

function installLyricsStub(lines: LyricLine[], trackKey = 'midnight sky test track|liquid artist') {
  const payload: LyricsPayload = {
    trackKey,
    synced: true,
    instrumental: false,
    lines,
  };
  const getLyrics = vi.fn().mockResolvedValue(payload);
  window.liquidAPI = {
    ...(window.liquidAPI ?? ({} as LiquidAPI)),
    getLyrics,
  };
  return getLyrics;
}

describe('macOS Dynamic Island Fluid Morphing Pill, Blur-Morph Lyrics & Hit-Test Coalescing', () => {
  beforeEach(() => {
    delete window.liquidAPI;
  });

  afterEach(() => {
    cleanup();
    delete window.liquidAPI;
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('displays synced active lyric text alongside live MiniAudioBars and adapts target width smoothly to short vs long phrases', async () => {
    const demo = createDemoBundle(1600, 960);
    const now = Date.now();
    const lines: LyricLine[] = [
      { timeSec: 2.0, text: 'Ngắm em' },
      { timeSec: 8.0, text: 'Ngắm em thật lâu, con tim anh yếu mềm' },
      {
        timeSec: 15.0,
        text: 'Anh chỉ muốn lái xe đưa em đi dạo vòng quanh thành phố lung linh suốt đêm nay',
      },
    ];
    installLyricsStub(lines, 'adaptive width song|liquid artist');

    let audioListener: ((data: AudioSpectrumState) => void) | null = null;
    const subscribeAudio = vi.fn((cb: (data: AudioSpectrumState) => void) => {
      audioListener = cb;
      return () => {
        if (audioListener === cb) audioListener = null;
      };
    });

    const baseProps = {
      telemetry: demo.telemetry,
      audio: demo.audio,
      subscribeAudio,
      pomodoro: { ...demo.pomodoro, running: false },
      config: { ...demo.config, islandMode: 'always' as const },
      displays: demo.displays,
      activeDisplay: demo.activeDisplay,
      theme: 'dark' as const,
      ambientColor: '#38bdf8',
      forceOpenSettingsSignal: 0,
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
      onHoverInteractive: vi.fn(),
      onExpandedChange: vi.fn(),
    };

    const { container, rerender } = render(
      <DynamicIsland
        {...baseProps}
        media={makePlayingMedia({ title: 'Adaptive Width Song', positionSec: 3.0 }, now)}
      />,
    );

    // Wait for async getLyrics payload to hydrate active short lyric
    await waitFor(() => {
      expect(screen.getByText('Ngắm em')).toBeTruthy();
    });

    const surface = container.querySelector<HTMLElement>('[data-island-surface="true"]')!;
    expect(surface).not.toBeNull();

    // 1. Short phrase -> minimum lyric pill width (268px) and enriched 40px height
    const shortWidth = Number(surface.getAttribute('data-target-width'));
    expect(shortWidth).toBe(COMPACT_LYRIC_MIN_WIDTH);
    expect(Number(surface.getAttribute('data-target-height'))).toBe(40);
    // Ambient vocal inner glow with zero backdrop-filter
    expect(surface.style.getPropertyValue('backdrop-filter')).toBe('');
    expect(surface.style.boxShadow).toContain('inset 0 0 16px');

    // Live MiniAudioBars are rendered and dance live alongside active lyrics
    const miniBars = container.querySelector<HTMLElement>('[data-mini-audio-bars="true"]')!;
    expect(miniBars).not.toBeNull();
    const barSpans = miniBars.querySelectorAll<HTMLElement>('span');
    expect(barSpans).toHaveLength(5);
    const initialTransform = barSpans[0].style.transform;

    act(() => {
      audioListener?.({
        bands: new Array(16).fill(0.92),
        peakL: 0.92,
        peakR: 0.92,
        volume: 0.7,
        muted: false,
        mode: 'loopback',
      });
    });
    expect(barSpans[0].style.transform).not.toBe(initialTransform);
    expect(barSpans[0].style.transform).toBe('scaleY(1.000)');

    // 2. Medium phrase -> smoothly expands to an intermediate 12px-quantized width between 268 and 416
    rerender(
      <DynamicIsland
        {...baseProps}
        media={makePlayingMedia(
          { title: 'Adaptive Width Song', positionSec: 9.5 },
          Date.now(),
        )}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText('Ngắm em thật lâu, con tim anh yếu mềm')).toBeTruthy();
    });
    const mediumWidth = Number(surface.getAttribute('data-target-width'));
    expect(mediumWidth).toBeGreaterThan(COMPACT_LYRIC_MIN_WIDTH);
    expect(mediumWidth).toBeLessThan(COMPACT_LYRIC_MAX_WIDTH);
    expect(mediumWidth % 8).toBe(0);

    // 3. Long phrase -> caps cleanly at 448px max pill width (well inside 520px window)
    rerender(
      <DynamicIsland
        {...baseProps}
        media={makePlayingMedia(
          { title: 'Adaptive Width Song', positionSec: 16.2 },
          Date.now(),
        )}
      />,
    );

    await waitFor(() => {
      expect(
        screen.getByText(
          'Anh chỉ muốn lái xe đưa em đi dạo vòng quanh thành phố lung linh suốt đêm nay',
        ),
      ).toBeTruthy();
    });
    const longWidth = Number(surface.getAttribute('data-target-width'));
    expect(longWidth).toBe(COMPACT_LYRIC_MAX_WIDTH);
    expect(container.querySelector('[data-mini-audio-bars="true"]')).not.toBeNull();

    // 4. Expanded Music tab gives SyncedLyricsView 50px height inside 262px expanded shell
    fireEvent.click(container.querySelector('button')!);
    await waitFor(() => {
      expect(Number(surface.getAttribute('data-target-height'))).toBe(262);
    });
    const toggleBtn = screen.getByRole('button', { name: 'Lời nhạc' });
    fireEvent.click(toggleBtn);
    expect(Number(surface.getAttribute('data-target-height'))).toBe(244);

    // Collapse back to compact in 'wave' mode -> falls back to 232x38 non-lyric compact dimensions
    fireEvent.click(screen.getByRole('button', { name: 'Thu gọn Dynamic Island' }));
    expect(Number(surface.getAttribute('data-target-width'))).toBe(232);
    expect(Number(surface.getAttribute('data-target-height'))).toBe(38);
  });

  it('shows armed 3-dot breathing wave + track title during pre-vocal intro and transitions cleanly at lines[0].timeSec', async () => {
    vi.useFakeTimers();
    const demo = createDemoBundle(1600, 960);
    const baseNow = new Date(2026, 11, 7, 23, 0, 0).getTime();
    vi.setSystemTime(baseNow);

    const lines: LyricLine[] = [
      { timeSec: 5.0, text: 'Câu hát đầu tiên vang lên dịu êm giữa màn đêm' },
      { timeSec: 11.0, text: 'Câu hát thứ hai nối tiếp' },
    ];
    installLyricsStub(lines, 'intro wave song|liquid artist');

    const props = {
      telemetry: demo.telemetry,
      audio: demo.audio,
      pomodoro: { ...demo.pomodoro, running: false },
      config: { ...demo.config, islandMode: 'always' as const },
      displays: demo.displays,
      activeDisplay: demo.activeDisplay,
      theme: 'dark' as const,
      ambientColor: '#a855f7',
      forceOpenSettingsSignal: 0,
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
      onHoverInteractive: vi.fn(),
    };

    // Start at positionSec = 1.0s (before lines[0].timeSec = 5.0s)
    const { container } = render(
      <DynamicIsland
        {...props}
        media={makePlayingMedia({ title: 'Intro Wave Song', positionSec: 1.0 }, baseNow)}
      />,
    );

    // Flush getLyrics promise microtasks
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const surface = container.querySelector<HTMLElement>('[data-island-surface="true"]')!;
    const interludeDots = container.querySelector<HTMLElement>('[data-lyrics-interlude="true"]');
    expect(interludeDots).not.toBeNull();
    expect(interludeDots?.querySelectorAll('span')).toHaveLength(3);
    expect(screen.getByText('Intro Wave Song')).toBeTruthy();
    expect(Number(surface.getAttribute('data-target-width'))).toBe(COMPACT_LYRIC_MIN_WIDTH);
    expect(Number(surface.getAttribute('data-target-height'))).toBe(38);
    expect(container.querySelector('[data-mini-audio-bars="true"]')).not.toBeNull();

    // Advance playback clock past lines[0].timeSec (5.0s) and let exit blur-morph spring finish
    await act(async () => {
      vi.advanceTimersByTime(4100);
    });
    await act(async () => {
      vi.advanceTimersByTime(700);
    });

    expect(
      screen.getByText('Câu hát đầu tiên vang lên dịu êm giữa màn đêm'),
    ).toBeTruthy();
    expect(container.querySelector('[data-lyrics-interlude="true"]')).toBeNull();
    expect(Number(surface.getAttribute('data-target-height'))).toBe(40);
    expect(Number(surface.getAttribute('data-target-width'))).toBeGreaterThan(
      COMPACT_LYRIC_MIN_WIDTH,
    );
  });

  it('drives 60fps direct-DOM karaoke highlight & long-phrase auto-pan, and disables blur/RAF cleanly in Eco ultraLight or runtime.frozen', async () => {
    const demo = createDemoBundle(1600, 960);
    const now = Date.now();
    // Defensively include word-level timestamps & endTimeSec as produced by enhanced LRC parsers
    const enhancedLine = {
      timeSec: 4.0,
      endTimeSec: 10.0,
      text: 'Một câu hát thật dài ngân vang qua màn sương đêm thành phố lung linh ánh đèn vàng',
      words: [
        { timeSec: 4.0, text: 'Một câu hát thật dài ' },
        { timeSec: 6.0, text: 'ngân vang qua màn sương đêm ' },
        { timeSec: 8.0, text: 'thành phố lung linh ánh đèn vàng' },
      ],
    } as LyricLine;

    expect(computeLyricLineProgress([enhancedLine], 0, 7.0, 180)).toBeGreaterThan(0.35);
    expect(computeLyricLineProgress([enhancedLine], 0, 7.0, 180)).toBeLessThan(0.75);
    expect(computeCompactLyricPillWidth(enhancedLine.text)).toBe(COMPACT_LYRIC_MAX_WIDTH);

    installLyricsStub([enhancedLine], 'karaoke pan song|liquid artist');

    const rafSpy = vi.spyOn(window, 'requestAnimationFrame');

    const makeProps = (runtime: WorkspaceRuntimeState) => ({
      media: makePlayingMedia({ title: 'Karaoke Pan Song', positionSec: 7.2 }, now),
      telemetry: demo.telemetry,
      audio: demo.audio,
      pomodoro: { ...demo.pomodoro, running: false },
      config: { ...demo.config, islandMode: 'always' as const },
      displays: demo.displays,
      activeDisplay: demo.activeDisplay,
      theme: 'dark' as const,
      ambientColor: '#10b981',
      forceOpenSettingsSignal: 0,
      runtime,
      onMediaAction: vi.fn(),
      onSetVolume: vi.fn(),
      onUpdatePomodoro: vi.fn(),
      onUpdateConfig: vi.fn(),
      onSwitchMonitor: vi.fn(),
      onResetLayout: vi.fn(),
      onSearchCity: vi.fn().mockResolvedValue([]),
      onSelectCity: vi.fn(),
      onToggleWidget: vi.fn(),
      onHoverInteractive: vi.fn(),
    });

    // 1. Active balanced runtime -> schedules RAF karaoke sweep + overflow auto-pan + edge mask
    const { container, rerender } = render(<DynamicIsland {...makeProps(demo.runtime)} />);

    await waitFor(() => {
      expect(screen.getByText(enhancedLine.text)).toBeTruthy();
    });

    const lyricSpan = container.querySelector<HTMLElement>('[data-compact-lyric="true"]')!;
    const viewport = container.querySelector<HTMLElement>('[data-lyric-viewport="true"]')!;
    expect(rafSpy).toHaveBeenCalled();
    expect(lyricSpan.style.backgroundImage).toContain('linear-gradient(90deg');
    expect(lyricSpan.style.transform).toMatch(/^translate3d\(-\d+(\.\d+)?px, 0, 0\)$/);
    expect(viewport.style.maskImage).toContain('linear-gradient(90deg');

    // 2. Desktop occluded (runtime.frozen = true, fullscreenActive = false) -> MUST KEEP full fluid morphing & 60fps karaoke!
    rafSpy.mockClear();
    rerender(
      <DynamicIsland
        {...makeProps({
          ...demo.runtime,
          desktopOccluded: true,
          fullscreenActive: false,
          effectivePerformanceMode: 'balanced',
          frozen: true,
        })}
      />,
    );

    const occludedSpan = container.querySelector<HTMLElement>('[data-compact-lyric="true"]')!;
    expect(occludedSpan.style.backgroundImage).toContain('linear-gradient(90deg');
    expect(occludedSpan.style.transform).toMatch(/^translate3d\(-\d+(\.\d+)?px, 0, 0\)$/);

    // 3. Eco ultraLight -> cancels RAF, strips GPU blur/karaoke/pan styles, preserves clean readable text
    rafSpy.mockClear();
    rerender(
      <DynamicIsland
        {...makeProps({ ...demo.runtime, effectivePerformanceMode: 'ultraLight', frozen: false })}
      />,
    );

    const ecoSpan = container.querySelector<HTMLElement>('[data-compact-lyric="true"]')!;
    const ecoMorph = container.querySelector<HTMLElement>('[data-lyric-morph-key]')!;
    const ecoViewport = container.querySelector<HTMLElement>('[data-lyric-viewport="true"]')!;
    expect(rafSpy).not.toHaveBeenCalled();
    expect(ecoSpan.textContent).toBe(enhancedLine.text);
    expect(ecoSpan.className).toContain('truncate');
    expect(ecoSpan.style.backgroundImage).toBe('');
    expect(ecoSpan.style.transform).toBe('');
    expect(ecoViewport.style.maskImage).toBe('');
    expect(ecoMorph.style.filter).toBe('');

    // 4. Fullscreen game active (fullscreenActive = true, frozen = true) -> keeps 0 RAF and 0 blur filter
    rafSpy.mockClear();
    rerender(
      <DynamicIsland
        {...makeProps({
          ...demo.runtime,
          fullscreenActive: true,
          effectivePerformanceMode: 'epic',
          frozen: true,
        })}
      />,
    );

    const fullscreenSpan = container.querySelector<HTMLElement>('[data-compact-lyric="true"]')!;
    const fullscreenMorph = container.querySelector<HTMLElement>('[data-lyric-morph-key]')!;
    expect(rafSpy).not.toHaveBeenCalled();
    expect(fullscreenSpan.textContent).toBe(enhancedLine.text);
    expect(fullscreenSpan.style.backgroundImage).toBe('');
    expect(fullscreenSpan.style.transform).toBe('');
    expect(fullscreenMorph.style.filter).toBe('');
  });

  it('coalesces 60fps ResizeObserver pill width morphs in IslandView (~90ms) with 8px horizontal pad and 4px width quantization', async () => {
    vi.useFakeTimers();
    const baseNow = new Date(2026, 11, 7, 23, 15, 0).getTime();
    vi.setSystemTime(baseNow);

    const resizeCallbacks: Array<() => void> = [];
    const OriginalResizeObserver = globalThis.ResizeObserver;
    class MockResizeObserver {
      private cb: () => void;
      constructor(cb: () => void) {
        this.cb = cb;
        resizeCallbacks.push(cb);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;

    try {
      const demo = createDemoBundle(1600, 960);
      const initial: InitialStatePayload = {
        config: { ...demo.config, islandMode: 'smart' },
        displays: demo.displays,
        activeDisplay: demo.activeDisplay,
        wallpaper: null,
        media: { ...demo.media, status: 'Paused', thumbnailBase64: null },
        telemetry: demo.telemetry,
        audio: demo.audio,
        weather: demo.weather,
        pomodoro: { ...demo.pomodoro, running: false },
        islandAutoHide: { obstructed: false, peeked: false },
        runtime: demo.runtime,
        dockApps: demo.dockApps,
        systemStatus: null,
      };

      const reportInteractiveRects = vi.fn();
      let autoHideCb: ((s: { obstructed: boolean; peeked: boolean }) => void) | null = null;

      window.liquidAPI = {
        getInitialState: vi.fn().mockResolvedValue(initial),
        onMedia: () => () => {},
        onTelemetry: () => () => {},
        onAudioSpectrum: () => () => {},
        onProcesses: () => () => {},
        onConfig: () => () => {},
        onDisplays: () => () => {},
        onWallpaper: () => () => {},
        onWeather: () => () => {},
        onPomodoro: () => () => {},
        onIslandAutoHide: (cb) => {
          autoHideCb = cb;
          return () => {};
        },
        onRuntime: () => () => {},
        onDockApps: () => () => {},
        onToast: () => () => {},
        onOpenSettings: () => () => {},
        mediaAction: vi.fn(),
        setVolume: vi.fn(),
        requestProcesses: vi.fn(),
        setIgnoreMouse: vi.fn(),
        setFocusable: vi.fn(),
        setIslandExpanded: vi.fn(),
        updateConfig: vi.fn().mockResolvedValue(initial.config),
        updateWidgetPosition: vi.fn().mockResolvedValue(initial.config),
        resetLayout: vi.fn().mockResolvedValue(initial.config),
        applyScene: vi.fn().mockResolvedValue(initial.config),
        dockAction: vi.fn(),
        pickDockApp: vi.fn().mockResolvedValue(null),
        requestDockApps: vi.fn(),
        restoreTaskbar: vi.fn().mockResolvedValue(undefined),
        toggleStudio: vi.fn().mockResolvedValue(true),
        toggleEco: vi.fn().mockResolvedValue('balanced'),
        switchMonitor: vi.fn().mockResolvedValue(undefined),
        searchCity: vi.fn().mockResolvedValue([]),
        selectCity: vi.fn().mockResolvedValue(undefined),
        refreshWeather: vi.fn().mockResolvedValue(undefined),
        updatePomodoro: vi.fn(),
        openSpotify: vi.fn(),
        openExternal: vi.fn(),
        reportInteractiveRects,
      };

      const { container } = render(<IslandView />);
      await act(async () => {
        await Promise.resolve();
      });

      // Synchronous initial mount report
      expect(reportInteractiveRects).toHaveBeenCalled();
      const pillEl = container.querySelector<HTMLElement>('[data-island-surface="true"]')!;
      expect(pillEl).not.toBeNull();

      let currentMorphWidth = 268;
      vi.spyOn(pillEl, 'getBoundingClientRect').mockImplementation(() => {
        const left = (520 - currentMorphWidth) / 2;
        return new DOMRect(left, 6, currentMorphWidth, 40);
      });

      reportInteractiveRects.mockClear();

      // Simulate 20 frames (320ms @ 16ms/frame) of fluid spring width expansion 268px -> 416px
      for (let frame = 1; frame <= 20; frame += 1) {
        currentMorphWidth = 268 + ((416 - 268) * frame) / 20;
        act(() => {
          vi.advanceTimersByTime(16);
          resizeCallbacks.forEach((cb) => cb());
        });
      }

      // Flush final trailing coalesced timer
      act(() => {
        vi.advanceTimersByTime(100);
      });

      // Coalesced from 20 60Hz frames down to <= 5 IPC calls!
      expect(reportInteractiveRects.mock.calls.length).toBeGreaterThanOrEqual(2);
      expect(reportInteractiveRects.mock.calls.length).toBeLessThanOrEqual(5);

      for (const [winKind, rects] of reportInteractiveRects.mock.calls) {
        expect(winKind).toBe('island');
        expect(rects).toHaveLength(1);
        expect(rects[0].width % 4).toBe(0);
      }

      // Final settled rect covers 416px pill + 8px left & 8px right safety pad (= 432px width)
      const finalRect = reportInteractiveRects.mock.calls.at(-1)![1][0];
      expect(finalRect.width).toBe(432);
      expect(finalRect.x).toBe((520 - 432) / 2);

      // Obstructing mid-coalesce cancels any pending 90ms trailing timer cleanly and preserves []
      currentMorphWidth = 340;
      act(() => {
        vi.advanceTimersByTime(16);
        resizeCallbacks.forEach((cb) => cb());
      });
      act(() => {
        autoHideCb?.({ obstructed: true, peeked: false });
      });
      expect(reportInteractiveRects.mock.calls.at(-1)).toEqual(['island', []]);

      act(() => {
        vi.advanceTimersByTime(200);
      });
      expect(reportInteractiveRects.mock.calls.at(-1)).toEqual(['island', []]);
    } finally {
      globalThis.ResizeObserver = OriginalResizeObserver;
    }
  });
});
