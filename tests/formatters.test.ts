import { describe, expect, it } from 'vitest';
import {
  describeWmoWeather,
  formatBytesPerSec,
  formatTimeMmSs,
  interpolateMediaPosition,
} from '../src/lib/formatters';
import {
  computeLyricLineProgress,
  findActiveLyricIndex,
  isInstrumentalInterlude,
} from '../src/lib/lyrics';
import type { LyricLine, MediaState } from '../src/lib/types';

function makeMedia(overrides: Partial<MediaState> = {}): MediaState {
  return {
    sourceApp: 'Spotify.exe',
    isSpotify: true,
    title: 'Anh Chỉ Muốn',
    artist: 'Ronboogz',
    album: 'Single',
    status: 'Playing',
    positionSec: 30,
    durationSec: 180,
    thumbnailBase64: null,
    updatedAt: 1_000_000,
    ...overrides,
  };
}

describe('formatters', () => {
  describe('formatBytesPerSec', () => {
    it('handles zero, negative, and non-finite values', () => {
      expect(formatBytesPerSec(0)).toBe('0 B/s');
      expect(formatBytesPerSec(-100)).toBe('0 B/s');
      expect(formatBytesPerSec(Number.NaN)).toBe('0 B/s');
      expect(formatBytesPerSec(Number.POSITIVE_INFINITY)).toBe('0 B/s');
    });

    it('formats B/s, KB/s, MB/s, and GB/s units cleanly', () => {
      expect(formatBytesPerSec(512)).toBe('512 B/s');
      expect(formatBytesPerSec(512.7)).toBe('513 B/s');
      expect(formatBytesPerSec(1024)).toBe('1.0 KB/s');
      expect(formatBytesPerSec(1536)).toBe('1.5 KB/s');
      expect(formatBytesPerSec(2.5 * 1024 * 1024)).toBe('2.5 MB/s');
      expect(formatBytesPerSec(1.5 * 1024 * 1024 * 1024)).toBe('1.5 GB/s');
    });
  });

  describe('formatTimeMmSs', () => {
    it('handles zero, negative, and non-finite inputs', () => {
      expect(formatTimeMmSs(0)).toBe('00:00');
      expect(formatTimeMmSs(-12)).toBe('00:00');
      expect(formatTimeMmSs(Number.NaN)).toBe('00:00');
      expect(formatTimeMmSs(Number.POSITIVE_INFINITY)).toBe('00:00');
    });

    it('zero-pads minutes and seconds and floors fractions', () => {
      expect(formatTimeMmSs(5)).toBe('00:05');
      expect(formatTimeMmSs(65)).toBe('01:05');
      expect(formatTimeMmSs(141.9)).toBe('02:21');
      expect(formatTimeMmSs(600)).toBe('10:00');
      expect(formatTimeMmSs(3661)).toBe('61:01');
    });
  });

  describe('interpolateMediaPosition', () => {
    it('returns 0 when media is null', () => {
      expect(interpolateMediaPosition(null, 1_005_000)).toBe(0);
    });

    it('advances smoothly while playing and clamps to durationSec', () => {
      const playing = makeMedia({ positionSec: 30, durationSec: 180, updatedAt: 1_000_000 });
      expect(interpolateMediaPosition(playing, 1_005_500)).toBeCloseTo(35.5, 5);
      expect(interpolateMediaPosition(playing, 1_200_000)).toBe(180);
      expect(interpolateMediaPosition(playing, 995_000)).toBe(30);
    });

    it('does not advance when paused, stopped, or closed', () => {
      expect(
        interpolateMediaPosition(makeMedia({ status: 'Paused', positionSec: 42 }), 1_010_000),
      ).toBe(42);
      expect(
        interpolateMediaPosition(makeMedia({ status: 'Stopped', positionSec: 0 }), 1_010_000),
      ).toBe(0);
      expect(
        interpolateMediaPosition(makeMedia({ status: 'Closed', positionSec: 10 }), 1_010_000),
      ).toBe(10);
    });

    it('handles zero duration and negative position safely', () => {
      const liveStream = makeMedia({
        status: 'Playing',
        positionSec: -5,
        durationSec: 0,
        updatedAt: 1_000_000,
      });
      expect(interpolateMediaPosition(liveStream, 1_003_000)).toBe(3);
    });
  });

  describe('describeWmoWeather', () => {
    it('maps clear sky differently for day and night', () => {
      expect(describeWmoWeather(0, true)).toEqual({ label: 'Trời quang', category: 'sun' });
      expect(describeWmoWeather(0, false)).toEqual({ label: 'Đêm quang', category: 'moon' });
    });

    it('maps cloud, fog, rain, snow, storm, and unknown WMO codes', () => {
      expect(describeWmoWeather(1, true)).toEqual({ label: 'Ít mây', category: 'partlyCloudy' });
      expect(describeWmoWeather(2, false)).toEqual({ label: 'Có mây', category: 'partlyCloudy' });
      expect(describeWmoWeather(3, true)).toEqual({ label: 'Nhiều mây', category: 'cloudy' });
      expect(describeWmoWeather(45, true)).toEqual({ label: 'Sương mù', category: 'fog' });
      expect(describeWmoWeather(53, true)).toEqual({ label: 'Mưa phùn', category: 'rain' });
      expect(describeWmoWeather(61, true)).toEqual({ label: 'Có mưa', category: 'rain' });
      expect(describeWmoWeather(65, true)).toEqual({ label: 'Mưa to', category: 'rain' });
      expect(describeWmoWeather(80, true)).toEqual({ label: 'Mưa rào', category: 'rain' });
      expect(describeWmoWeather(73, true)).toEqual({ label: 'Tuyết rơi', category: 'cloudy' });
      expect(describeWmoWeather(95, true)).toEqual({ label: 'Dông bão', category: 'storm' });
      expect(describeWmoWeather(999, true)).toEqual({ label: 'Có mây', category: 'partlyCloudy' });
      expect(describeWmoWeather(999, false)).toEqual({ label: 'Có mây', category: 'moon' });
    });
  });

  describe('findActiveLyricIndex', () => {
    const lines = [
      { timeSec: 10.5, text: 'Line 1' },
      { timeSec: 18.2, text: 'Line 2' },
      { timeSec: 25.0, text: 'Line 3' },
    ];

    it('returns -1 during intro and binary-searches active vocal line accurately', () => {
      expect(findActiveLyricIndex([], 12)).toBe(-1);
      expect(findActiveLyricIndex(lines, 5.0)).toBe(-1);
      expect(findActiveLyricIndex(lines, 10.5)).toBe(0);
      expect(findActiveLyricIndex(lines, 18.0, 0)).toBe(0);
      expect(findActiveLyricIndex(lines, 18.2)).toBe(1);
      expect(findActiveLyricIndex(lines, 99.0)).toBe(2);
    });
  });

  describe('computeLyricLineProgress', () => {
    it('returns 0 for out-of-bounds activeIndex or non-finite positionSec', () => {
      const lines: LyricLine[] = [{ timeSec: 10, endTimeSec: 14, text: 'Hello world' }];
      expect(computeLyricLineProgress(lines, -1, 11)).toBe(0);
      expect(computeLyricLineProgress(lines, 1, 11)).toBe(0);
      expect(computeLyricLineProgress(lines, 0, Number.NaN)).toBe(0);
      expect(computeLyricLineProgress(lines, 0, Number.POSITIVE_INFINITY)).toBe(0);
    });

    it('interpolates character-weighted progress smoothly across word-timed lines', () => {
      // 'Em là ai' -> 8 chars total: 'Em ' (3/8 = 0.375), 'là ' (3/8 = 0.375), 'ai' (2/8 = 0.25)
      const lines: LyricLine[] = [
        {
          timeSec: 10,
          endTimeSec: 12,
          text: 'Em là ai',
          words: [
            { timeSec: 10.0, text: 'Em' },
            { timeSec: 10.6, text: 'là' },
            { timeSec: 11.2, text: 'ai' },
          ],
        },
      ];

      expect(computeLyricLineProgress(lines, 0, 9.5)).toBe(0);
      expect(computeLyricLineProgress(lines, 0, 10.0)).toBe(0);
      expect(computeLyricLineProgress(lines, 0, 10.3)).toBeCloseTo(0.1875, 5);
      expect(computeLyricLineProgress(lines, 0, 10.6)).toBeCloseTo(0.375, 5);
      expect(computeLyricLineProgress(lines, 0, 10.9)).toBeCloseTo(0.5625, 5);
      expect(computeLyricLineProgress(lines, 0, 11.2)).toBeCloseTo(0.75, 5);
      expect(computeLyricLineProgress(lines, 0, 11.6)).toBeCloseTo(0.875, 5);
      expect(computeLyricLineProgress(lines, 0, 12.0)).toBe(1);
      expect(computeLyricLineProgress(lines, 0, 15.0)).toBe(1);
    });

    it('interpolates line-timed progress within natural singing window and clamps to [0, 1]', () => {
      const lines: LyricLine[] = [
        // 36 chars -> natural window = 3.42s, capped by explicit endTimeSec = 13.0 (3.0s)
        { timeSec: 10, endTimeSec: 13, text: 'Ngắm em thật lâu con tim anh yếu mềm' },
        // 12 chars -> natural window = max(2.0, 1.14) = 2.0s -> caps 25s solo gap at 22.0s
        { timeSec: 20, text: 'Short phrase' },
        { timeSec: 45, text: 'After guitar solo' },
      ];

      expect(computeLyricLineProgress(lines, 0, 9.8)).toBe(0);
      expect(computeLyricLineProgress(lines, 0, 10.0)).toBe(0);
      expect(computeLyricLineProgress(lines, 0, 11.5)).toBeCloseTo(0.5, 5);
      expect(computeLyricLineProgress(lines, 0, 13.0)).toBe(1);
      expect(computeLyricLineProgress(lines, 0, 16.0)).toBe(1);

      expect(computeLyricLineProgress(lines, 1, 21.0)).toBeCloseTo(0.5, 5);
      expect(computeLyricLineProgress(lines, 1, 22.0)).toBe(1);
      expect(computeLyricLineProgress(lines, 1, 35.0)).toBe(1);
    });
  });

  describe('isInstrumentalInterlude', () => {
    it('returns false for empty lyrics or non-finite positionSec', () => {
      expect(isInstrumentalInterlude([], -1, 3)).toBe(false);
      expect(
        isInstrumentalInterlude([{ timeSec: 10, text: 'Line 1' }], -1, Number.NaN),
      ).toBe(false);
    });

    it('detects pre-vocal intro >= 2.0s and exits 0.25s before first vocal line', () => {
      const withIntro: LyricLine[] = [{ timeSec: 8.0, text: 'First verse' }];
      expect(isInstrumentalInterlude(withIntro, -1, 2.0)).toBe(true);
      expect(isInstrumentalInterlude(withIntro, -1, 7.6)).toBe(true);
      expect(isInstrumentalInterlude(withIntro, -1, 7.8)).toBe(false);

      const immediateStart: LyricLine[] = [{ timeSec: 1.2, text: 'Immediate vocal' }];
      expect(isInstrumentalInterlude(immediateStart, -1, 0.3)).toBe(false);
    });

    it('stays false during active vocals and tight line transitions (< 8s)', () => {
      const tightLines: LyricLine[] = [
        { timeSec: 10.0, endTimeSec: 14.2, text: 'Em là ai từ đâu bước đến' },
        { timeSec: 15.0, endTimeSec: 19.5, text: 'Ngọt ngào trong sương' },
      ];
      expect(isInstrumentalInterlude(tightLines, 0, 12.0)).toBe(false);
      expect(isInstrumentalInterlude(tightLines, 0, 14.6)).toBe(false);
    });

    it('detects mid-song solo breaks after endTimeSec or natural phrase end', () => {
      const soloLines: LyricLine[] = [
        { timeSec: 28.0, endTimeSec: 35.0, text: 'Con tim anh yếu mềm' },
        { timeSec: 52.0, text: 'Cầm tay anh dựa vai anh' },
        { timeSec: 68.0, text: 'Final reprise after second solo' },
      ];

      // Line 0 has explicit endTimeSec = 35.0 -> interlude window is (35.8, 51.65)
      expect(isInstrumentalInterlude(soloLines, 0, 31.5)).toBe(false);
      expect(isInstrumentalInterlude(soloLines, 0, 35.5)).toBe(false);
      expect(isInstrumentalInterlude(soloLines, 0, 36.0)).toBe(true);
      expect(isInstrumentalInterlude(soloLines, 0, 44.0)).toBe(true);
      expect(isInstrumentalInterlude(soloLines, 0, 51.75)).toBe(false);

      // Line 1 has no explicit endTimeSec (23 chars -> 52 + max(2.5, 2.3) + 0.8 = 55.3)
      expect(isInstrumentalInterlude(soloLines, 1, 53.5)).toBe(false);
      expect(isInstrumentalInterlude(soloLines, 1, 56.0)).toBe(true);
      expect(isInstrumentalInterlude(soloLines, 1, 67.8)).toBe(false);
    });
  });
});
