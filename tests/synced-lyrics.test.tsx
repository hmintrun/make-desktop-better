import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { SyncedLyricsView } from '../src/components/widgets/SyncedLyricsView';
import type { LyricLine, MediaState } from '../src/lib/types';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const SAMPLE_LINES: LyricLine[] = [
  { timeSec: 4.0, text: 'Em là ai từ đâu bước đến nơi đây dịu dàng chân phương' },
  { timeSec: 9.2, text: 'Em là ai tựa như ánh nắng ban mai ngọt ngào trong sương' },
  { timeSec: 14.5, text: 'Ngắm em thật lâu, con tim anh yếu mềm' },
  { timeSec: 27.0, text: 'Cầm tay anh, dựa vai anh, kề bên anh nơi này có anh' },
];

describe('SyncedLyricsView — Apple Liquid Glass Live Lyrics Stage', () => {
  it('renders rolling prev/active/next lines at height >= 48 and supports click-to-seek on current and upcoming lines', () => {
    const onSeek = vi.fn();

    const { rerender } = render(
      <SyncedLyricsView
        lines={SAMPLE_LINES}
        synced={true}
        positionSec={10.0}
        isPlaying={true}
        animate={true}
        accentColor="#1DB954"
        theme="dark"
        height={52}
        onSeek={onSeek}
      />,
    );

    const prevBtn = screen.getByText(SAMPLE_LINES[0].text).closest('button');
    const activeBtn = screen.getByText(SAMPLE_LINES[1].text).closest('button');
    const nextBtn = screen.getByText(SAMPLE_LINES[2].text).closest('button');

    expect(prevBtn).not.toBeNull();
    expect(activeBtn).not.toBeNull();
    expect(nextBtn).not.toBeNull();
    expect(prevBtn?.getAttribute('data-lyric-slot')).toBe('prev');
    expect(activeBtn?.getAttribute('data-lyric-slot')).toBe('active');
    expect(nextBtn?.getAttribute('data-lyric-slot')).toBe('next');

    fireEvent.click(activeBtn!);
    expect(onSeek).toHaveBeenCalledWith(SAMPLE_LINES[1].timeSec);

    fireEvent.click(nextBtn!);
    expect(onSeek).toHaveBeenCalledWith(SAMPLE_LINES[2].timeSec);
    expect(onSeek).toHaveBeenCalledTimes(2);

    // Compact height (< 48, e.g. Dynamic Island) hides the departing top echo line
    rerender(
      <SyncedLyricsView
        lines={SAMPLE_LINES}
        synced={true}
        positionSec={10.0}
        isPlaying={false}
        animate={false}
        accentColor="#1DB954"
        theme="light"
        height={40}
        variant="island"
        onSeek={onSeek}
      />,
    );

    expect(screen.queryByText(SAMPLE_LINES[0].text)).toBeNull();
    expect(screen.getByText(SAMPLE_LINES[1].text)).toBeTruthy();
    expect(screen.getByText(SAMPLE_LINES[2].text)).toBeTruthy();
  });

  it('renders loading state, instrumental track state, and Apple Music 3-dot interlude during intro and long instrumental gaps', () => {
    const onSeek = vi.fn();

    const { rerender, container } = render(
      <SyncedLyricsView
        lines={[]}
        synced={false}
        loading={true}
        positionSec={0}
        isPlaying={true}
        accentColor="#38BDF8"
        theme="dark"
        height={52}
      />,
    );

    expect(screen.getByText('Đang đồng bộ lời bài hát...')).toBeTruthy();

    rerender(
      <SyncedLyricsView
        lines={[]}
        synced={false}
        loading={false}
        instrumental={true}
        positionSec={12}
        isPlaying={true}
        accentColor="#38BDF8"
        theme="light"
        height={52}
      />,
    );

    expect(screen.getByText('Bản nhạc không lời (Instrumental)')).toBeTruthy();

    // Pre-vocal intro before lines[0].timeSec (4.0s)
    rerender(
      <SyncedLyricsView
        lines={SAMPLE_LINES}
        synced={true}
        loading={false}
        instrumental={false}
        positionSec={1.2}
        isPlaying={true}
        animate={true}
        accentColor="#38BDF8"
        theme="dark"
        height={52}
        onSeek={onSeek}
      />,
    );

    const introInterlude = screen.getByTestId('lyrics-interlude');
    expect(introInterlude).toBeTruthy();
    const introDots = container.querySelectorAll('.liquid-interlude-dot');
    expect(introDots.length).toBe(3);

    // First vocal line is previewed underneath and seekable
    const firstLinePreview = screen.getByText(SAMPLE_LINES[0].text).closest('button');
    expect(firstLinePreview?.getAttribute('data-lyric-slot')).toBe('next');
    fireEvent.click(firstLinePreview!);
    expect(onSeek).toHaveBeenCalledWith(SAMPLE_LINES[0].timeSec);

    // Mid-song instrumental break: SAMPLE_LINES[2] (14.5s) -> SAMPLE_LINES[3] (27.0s) has a 12.5s (>= 8s) gap
    rerender(
      <SyncedLyricsView
        lines={SAMPLE_LINES}
        synced={true}
        positionSec={22.5}
        isPlaying={true}
        animate={true}
        accentColor="#38BDF8"
        theme="dark"
        height={52}
        onSeek={onSeek}
      />,
    );

    expect(container.querySelector('[data-interlude-kind="gap"]')).not.toBeNull();
    expect(screen.getByText('Nhạc dạo...')).toBeTruthy();
    expect(screen.getByText(SAMPLE_LINES[3].text)).toBeTruthy();
  });

  it('schedules zero requestAnimationFrame callbacks and disables blur/pulse animations when animate={false} (Eco/frozen mode)', () => {
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame');

    const { container, rerender } = render(
      <SyncedLyricsView
        lines={SAMPLE_LINES}
        synced={true}
        positionSec={5.5}
        isPlaying={true}
        animate={false}
        accentColor="#1DB954"
        theme="dark"
        height={52}
      />,
    );

    expect(rafSpy).not.toHaveBeenCalled();
    expect(container.querySelector('.liquid-karaoke-text')).toBeNull();
    expect(container.querySelector('.animate-pulse')).toBeNull();

    // Pre-vocal 3-dot interlude in frozen mode marks dots data-paused="true" and still schedules 0 RAF
    rerender(
      <SyncedLyricsView
        lines={SAMPLE_LINES}
        synced={true}
        positionSec={0.8}
        isPlaying={true}
        animate={false}
        accentColor="#1DB954"
        theme="dark"
        height={52}
      />,
    );

    expect(rafSpy).not.toHaveBeenCalled();
    const pausedDots = container.querySelectorAll('.liquid-interlude-dot[data-paused="true"]');
    expect(pausedDots.length).toBe(3);
  });

  it('drives 60fps CSS --lyric-progress karaoke sweep (including optional word-level timestamps & horizontal pan) and cancels RAF on pause', () => {
    const rafCallbacks: FrameRequestCallback[] = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });
    const cancelSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});

    const wordSyncedLines = [
      {
        timeSec: 0,
        endTimeSec: 4,
        text: 'Anh chỉ muốn lái xe đưa em đi dạo vòng quanh thành phố đêm nay',
        words: [
          { timeSec: 0.0, text: 'Anh chỉ muốn' },
          { timeSec: 1.2, text: 'lái xe đưa em' },
          { timeSec: 2.5, text: 'đi dạo vòng quanh thành phố đêm nay' },
        ],
      } as LyricLine,
      { timeSec: 5.0, text: 'Gió nhẹ mơn man qua làn tóc' },
    ];

    const { container, rerender } = render(
      <SyncedLyricsView
        lines={wordSyncedLines}
        synced={true}
        positionSec={2.0}
        isPlaying={true}
        animate={true}
        accentColor="#1DB954"
        theme="dark"
        height={52}
      />,
    );

    const karaokeSpan = container.querySelector('.liquid-karaoke-text') as HTMLSpanElement | null;
    expect(karaokeSpan).not.toBeNull();
    const trackSpan = karaokeSpan!.parentElement as HTMLSpanElement;

    // Simulate overflowing long Vietnamese line inside a compact widget track
    Object.defineProperty(karaokeSpan!, 'scrollWidth', { configurable: true, value: 420 });
    Object.defineProperty(trackSpan, 'clientWidth', { configurable: true, value: 260 });

    expect(rafCallbacks.length).toBeGreaterThan(0);
    act(() => {
      const latestCb = rafCallbacks[rafCallbacks.length - 1];
      latestCb(32);
    });

    const progressVar = karaokeSpan!.style.getPropertyValue('--lyric-progress');
    expect(progressVar).toMatch(/%$/);
    expect(parseFloat(progressVar)).toBeGreaterThan(15);
    expect(karaokeSpan!.style.transform).toContain('translate3d(-');

    // Pausing immediately cancels the RAF loop
    rerender(
      <SyncedLyricsView
        lines={wordSyncedLines}
        synced={true}
        positionSec={2.0}
        isPlaying={false}
        animate={true}
        accentColor="#1DB954"
        theme="dark"
        height={52}
      />,
    );

    expect(cancelSpy).toHaveBeenCalled();
  });

  it('switches lines at exact timestamp boundaries via media prop without waiting for parent positionSec updates', () => {
    vi.useFakeTimers();
    const startMs = new Date('2026-12-07T16:00:00Z').getTime();
    vi.setSystemTime(startMs);

    const media: MediaState = {
      sourceApp: 'Spotify.exe',
      isSpotify: true,
      title: 'Nơi Này Có Anh',
      artist: 'Sơn Tùng M-TP',
      album: 'Single',
      status: 'Playing',
      positionSec: 3.6,
      durationSec: 260,
      thumbnailBase64: null,
      updatedAt: startMs,
    };

    render(
      <SyncedLyricsView
        media={media}
        lines={SAMPLE_LINES}
        synced={true}
        positionSec={3.6}
        isPlaying={true}
        animate={true}
        accentColor="#1DB954"
        theme="dark"
        height={52}
      />,
    );

    // At 3.6s (+0.14s lead = 3.74s < 4.0s), still in pre-vocal intro
    expect(screen.getByTestId('lyrics-interlude')).toBeTruthy();

    // Advance clock by 350ms -> 3.95s (+0.14s lead = 4.09s >= 4.0s) without updating parent positionSec prop!
    act(() => {
      vi.advanceTimersByTime(350);
    });

    const activeLine = screen.getByText(SAMPLE_LINES[0].text).closest('button');
    expect(activeLine?.getAttribute('data-lyric-slot')).toBe('active');
  });
});
