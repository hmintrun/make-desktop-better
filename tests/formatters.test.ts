import { describe, expect, it } from 'vitest';
import {
  describeWmoWeather,
  formatBytesPerSec,
  formatTimeMmSs,
  interpolateMediaPosition,
} from '../src/lib/formatters';
import { findActiveLyricIndex } from '../src/lib/lyrics';
import type { MediaState } from '../src/lib/types';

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
});
