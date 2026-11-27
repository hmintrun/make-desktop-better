import type { MediaState } from './types';

export type WeatherCategory =
  | 'sun'
  | 'moon'
  | 'partlyCloudy'
  | 'cloudy'
  | 'rain'
  | 'storm'
  | 'fog';

/**
 * Formats a throughput value in bytes/sec into a compact human-readable string.
 */
export function formatBytesPerSec(bps: number): string {
  if (!Number.isFinite(bps) || bps <= 0) {
    return '0 B/s';
  }
  if (bps < 1024) {
    return `${Math.round(bps)} B/s`;
  }
  if (bps < 1024 * 1024) {
    return `${(bps / 1024).toFixed(1)} KB/s`;
  }
  if (bps < 1024 * 1024 * 1024) {
    return `${(bps / (1024 * 1024)).toFixed(1)} MB/s`;
  }
  return `${(bps / (1024 * 1024 * 1024)).toFixed(1)} GB/s`;
}

/**
 * Formats seconds into a zero-padded mm:ss timestamp.
 */
export function formatTimeMmSs(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) {
    return '00:00';
  }
  const total = Math.floor(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

/**
 * Estimates current media playback position in seconds from the latest snapshot timestamp.
 */
export function interpolateMediaPosition(
  media: MediaState | null,
  nowMs: number = Date.now(),
): number {
  if (!media) {
    return 0;
  }
  const base = Number.isFinite(media.positionSec) ? Math.max(0, media.positionSec) : 0;
  const duration = Number.isFinite(media.durationSec) && media.durationSec > 0
    ? media.durationSec
    : 0;

  let pos = base;
  if (media.status === 'Playing' && Number.isFinite(media.updatedAt)) {
    const elapsedSec = Math.max(0, (nowMs - media.updatedAt) / 1000);
    pos = base + elapsedSec;
  }

  return duration > 0 ? Math.min(duration, pos) : pos;
}

/**
 * Maps an Open-Meteo WMO weather code and day/night flag to a Vietnamese label and icon category.
 */
export function describeWmoWeather(
  code: number,
  isDay: boolean = true,
): { label: string; category: WeatherCategory } {
  if (code === 0) {
    return {
      label: isDay ? 'Trời quang' : 'Đêm quang',
      category: isDay ? 'sun' : 'moon',
    };
  }
  if (code === 1 || code === 2) {
    return {
      label: code === 1 ? 'Ít mây' : 'Có mây',
      category: 'partlyCloudy',
    };
  }
  if (code === 3) {
    return {
      label: 'Nhiều mây',
      category: 'cloudy',
    };
  }
  if (code === 45 || code === 48) {
    return {
      label: 'Sương mù',
      category: 'fog',
    };
  }
  if (
    (code >= 51 && code <= 57) ||
    (code >= 61 && code <= 67) ||
    (code >= 80 && code <= 82)
  ) {
    let label = 'Có mưa';
    if (code >= 51 && code <= 57) {
      label = 'Mưa phùn';
    } else if (code === 65 || code === 82) {
      label = 'Mưa to';
    } else if (code >= 80) {
      label = 'Mưa rào';
    }
    return {
      label,
      category: 'rain',
    };
  }
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) {
    return {
      label: 'Tuyết rơi',
      category: 'cloudy',
    };
  }
  if (code === 95 || code === 96 || code === 99) {
    return {
      label: 'Dông bão',
      category: 'storm',
    };
  }
  return {
    label: 'Có mây',
    category: isDay ? 'partlyCloudy' : 'moon',
  };
}
