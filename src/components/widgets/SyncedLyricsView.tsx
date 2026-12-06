import React from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Music2 } from 'lucide-react';
import type { LyricLine, ResolvedTheme } from '../../lib/types';
import { findActiveLyricIndex } from '../../lib/lyrics';

function parseRgb(color: string | null | undefined): { r: number; g: number; b: number } {
  if (!color) return { r: 29, g: 185, b: 84 };
  const trimmed = color.trim();
  const rgbMatch = trimmed.match(
    /rgba?\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)/i,
  );
  if (rgbMatch) {
    return {
      r: Math.min(255, Math.max(0, Math.round(Number(rgbMatch[1])))),
      g: Math.min(255, Math.max(0, Math.round(Number(rgbMatch[2])))),
      b: Math.min(255, Math.max(0, Math.round(Number(rgbMatch[3])))),
    };
  }
  const hex = trimmed.startsWith('#') ? trimmed.slice(1) : trimmed;
  if (/^[0-9a-f]{6}$/i.test(hex)) {
    return {
      r: parseInt(hex.slice(0, 2), 16),
      g: parseInt(hex.slice(2, 4), 16),
      b: parseInt(hex.slice(4, 6), 16),
    };
  }
  return { r: 29, g: 185, b: 84 };
}

export interface SyncedLyricsViewProps {
  lines: readonly LyricLine[];
  synced: boolean;
  instrumental?: boolean;
  loading?: boolean;
  positionSec: number;
  isPlaying: boolean;
  animate?: boolean;
  accentColor: string | null;
  theme: ResolvedTheme;
  height?: number;
  onSeek?: (positionSec: number) => void;
  className?: string;
}

/**
 * Apple-Music-inspired Liquid Glass synced lyrics strip replacing the waveform area.
 * Displays the active vocal line with ambient glow + the upcoming line below, and supports
 * click-to-seek on synced lyric lines.
 */
export const SyncedLyricsView = React.memo(function SyncedLyricsView({
  lines,
  synced,
  instrumental = false,
  loading = false,
  positionSec,
  isPlaying,
  animate = true,
  accentColor,
  theme,
  height = 44,
  onSeek,
  className = '',
}: SyncedLyricsViewProps) {
  const isLight = theme === 'light';
  const rgb = parseRgb(accentColor);
  const activeIdx = findActiveLyricIndex(lines, positionSec);

  const primaryText = isLight ? 'text-[#0F172A]' : 'text-white';
  const secondaryText = isLight ? 'text-[#0F172A]/52' : 'text-slate-200/52';
  const surfaceBg = isLight
    ? `linear-gradient(135deg, rgba(255,255,255,0.46) 0%, rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0.10) 100%)`
    : `linear-gradient(135deg, rgba(255,255,255,0.07) 0%, rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0.16) 100%)`;
  const borderCol = isLight ? 'rgba(255,255,255,0.72)' : 'rgba(255,255,255,0.14)';
  const dotColor = isLight
    ? `rgb(${Math.max(12, rgb.r - 20)}, ${Math.max(18, rgb.g - 20)}, ${Math.max(32, rgb.b - 10)})`
    : `rgb(${Math.min(255, rgb.r + 75)}, ${Math.min(255, rgb.g + 75)}, ${Math.min(255, rgb.b + 75)})`;

  if (loading) {
    return (
      <div
        className={`w-full rounded-xl border px-3 flex items-center justify-center gap-2 select-none overflow-hidden ${className}`}
        style={{ height, background: surfaceBg, borderColor: borderCol }}
      >
        <span
          className="w-1.5 h-1.5 rounded-full animate-pulse flex-shrink-0"
          style={{ backgroundColor: dotColor }}
        />
        <span className={`text-[11.5px] font-medium truncate ${secondaryText}`}>
          Đang đồng bộ lời bài hát...
        </span>
      </div>
    );
  }

  if (instrumental) {
    return (
      <div
        className={`w-full rounded-xl border px-3 flex items-center justify-center gap-1.5 select-none overflow-hidden ${className}`}
        style={{ height, background: surfaceBg, borderColor: borderCol }}
      >
        <Music2 className="w-3.5 h-3.5 opacity-65 flex-shrink-0" />
        <span className={`text-[11.5px] font-medium truncate ${secondaryText}`}>
          Bản nhạc không lời (Instrumental)
        </span>
      </div>
    );
  }

  if (lines.length === 0) {
    return null;
  }

  const currentLine = activeIdx >= 0 ? lines[activeIdx] : null;
  const nextLine =
    activeIdx >= 0
      ? lines[activeIdx + 1] ?? null
      : lines[0] ?? null;

  const canSeek = Boolean(synced && onSeek);

  return (
    <div
      data-no-drag="true"
      className={`w-full rounded-xl border px-3 py-1 flex flex-col justify-center gap-0.5 select-none overflow-hidden relative ${className}`}
      style={{ height, background: surfaceBg, borderColor: borderCol }}
    >
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.button
          key={currentLine ? `line-${activeIdx}` : 'intro'}
          type="button"
          disabled={!canSeek || !currentLine}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            if (canSeek && currentLine) {
              onSeek?.(currentLine.timeSec);
            }
          }}
          initial={animate ? { opacity: 0, y: 8 } : false}
          animate={{ opacity: 1, y: 0 }}
          exit={animate ? { opacity: 0, y: -8 } : undefined}
          transition={{ duration: animate ? 0.2 : 0, ease: [0.22, 1, 0.36, 1] }}
          title={currentLine?.text}
          className={`w-full flex items-center gap-1.5 text-left min-w-0 focus:outline-none ${
            canSeek && currentLine ? 'cursor-pointer hover:opacity-90' : 'cursor-default'
          }`}
        >
          <span
            className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${
              isPlaying && animate ? 'animate-pulse' : ''
            }`}
            style={{ backgroundColor: dotColor }}
          />
          <span
            className={`flex-1 min-w-0 text-[12px] font-semibold tracking-tight leading-snug truncate ${primaryText}`}
          >
            {currentLine ? currentLine.text : '♪ Nhạc dạo đầu...'}
          </span>
        </motion.button>
      </AnimatePresence>

      {nextLine && (
        <button
          type="button"
          disabled={!canSeek}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            if (canSeek) {
              onSeek?.(nextLine.timeSec);
            }
          }}
          title={nextLine.text}
          className={`w-full pl-3 text-left text-[10.5px] font-medium leading-tight truncate focus:outline-none ${secondaryText} ${
            canSeek ? 'cursor-pointer hover:opacity-80' : 'cursor-default'
          }`}
        >
          {nextLine.text}
        </button>
      )}
    </div>
  );
});
