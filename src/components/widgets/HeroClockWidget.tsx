import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Check, GripHorizontal, Plus, X } from 'lucide-react';
import type {
  CountdownItem,
  HeroClockConfig,
  HeroClockFont,
  ResolvedTheme,
} from '../../lib/types';
import { getDayProgressPercent, getDaysUntil } from '../../lib/scenes';

export interface HeroClockWidgetProps {
  heroClock: HeroClockConfig;
  theme: ResolvedTheme;
  locked?: boolean;
  frozen?: boolean;
  onUpdateHeroClock: (patch: Partial<HeroClockConfig>) => void;
  onInputFocusChange?: (focused: boolean) => void;
}

const VI_WEEKDAYS = [
  'Chủ Nhật',
  'Thứ Hai',
  'Thứ Ba',
  'Thứ Tư',
  'Thứ Năm',
  'Thứ Sáu',
  'Thứ Bảy',
];

const ACCENTS: CountdownItem['accent'][] = ['sky', 'emerald', 'amber', 'rose', 'violet'];

const ACCENT_TOKENS: Record<
  CountdownItem['accent'],
  { dot: string; ring: string; lightTint: string; darkTint: string }
> = {
  sky: {
    dot: '#38BDF8',
    ring: 'rgba(56, 189, 248, 0.45)',
    lightTint: 'rgba(56, 189, 248, 0.16)',
    darkTint: 'rgba(56, 189, 248, 0.22)',
  },
  emerald: {
    dot: '#34D399',
    ring: 'rgba(52, 211, 153, 0.45)',
    lightTint: 'rgba(16, 185, 129, 0.15)',
    darkTint: 'rgba(52, 211, 153, 0.22)',
  },
  amber: {
    dot: '#FBBF24',
    ring: 'rgba(251, 191, 36, 0.45)',
    lightTint: 'rgba(245, 158, 11, 0.16)',
    darkTint: 'rgba(251, 191, 36, 0.22)',
  },
  rose: {
    dot: '#FB7185',
    ring: 'rgba(251, 113, 133, 0.45)',
    lightTint: 'rgba(244, 63, 94, 0.15)',
    darkTint: 'rgba(251, 113, 133, 0.22)',
  },
  violet: {
    dot: '#A78BFA',
    ring: 'rgba(167, 139, 250, 0.45)',
    lightTint: 'rgba(139, 92, 246, 0.16)',
    darkTint: 'rgba(167, 139, 250, 0.22)',
  },
};

const FONT_PRESETS: Record<
  HeroClockFont,
  { className: string; style: React.CSSProperties }
> = {
  liquid: {
    className: 'font-hero-liquid',
    style: {
      fontFamily:
        '"SF Pro Display", "Segoe UI Variable Display", "Segoe UI", system-ui, -apple-system, sans-serif',
      fontWeight: 700,
      letterSpacing: '-0.04em',
    },
  },
  editorial: {
    className: 'font-hero-editorial',
    style: {
      fontFamily: '"New York", "Iowan Old Style", "Georgia", "Times New Roman", serif',
      fontWeight: 600,
      letterSpacing: '-0.02em',
    },
  },
  mono: {
    className: 'font-hero-mono',
    style: {
      fontFamily: '"SF Mono", "Cascadia Code", "JetBrains Mono", Consolas, monospace',
      fontWeight: 600,
      letterSpacing: '-0.03em',
    },
  },
};

function getSmartVietnameseGreeting(hour: number): string {
  if (hour >= 5 && hour < 11) return 'Chào buổi sáng';
  if (hour >= 11 && hour < 14) return 'Buổi trưa thư thái';
  if (hour >= 14 && hour < 18) return 'Chiều năng suất';
  if (hour >= 18 && hour < 22) return 'Tối nhẹ nhàng';
  return 'Đêm tập trung';
}

function formatVietnameseDate(date: Date): string {
  const weekday = VI_WEEKDAYS[date.getDay()];
  return `${weekday}, ${date.getDate()} Tháng ${date.getMonth() + 1}`;
}

function defaultTargetIsoDate(daysAhead = 14): string {
  const d = new Date();
  d.setDate(d.getDate() + daysAhead);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function formatDaysChip(days: number): string {
  if (days > 0) return `Còn ${days} ngày`;
  if (days === 0) return 'Hôm nay';
  return `Đã qua ${Math.abs(days)} ngày`;
}

/**
 * Centerpiece Apple Lock Screen style floating editorial Hero Clock & Exam/Goal Countdowns.
 * Borderless airy typography with adaptive wallpaper contrast + delicate Liquid Glass pill bar.
 */
export const HeroClockWidget = React.memo(function HeroClockWidget({
  heroClock,
  theme,
  locked = false,
  frozen = false,
  onUpdateHeroClock,
  onInputFocusChange,
}: HeroClockWidgetProps) {
  const isLight = theme === 'light';
  const [now, setNow] = useState<Date>(() => new Date());
  const [adding, setAdding] = useState(false);
  const [draftTitle, setDraftTitle] = useState('');
  const [draftDate, setDraftDate] = useState(() => defaultTargetIsoDate(14));
  const [draftAccent, setDraftAccent] = useState<CountdownItem['accent']>('sky');

  const formRef = useRef<HTMLFormElement | null>(null);
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const focusedRef = useRef(false);

  const setInputFocus = (focused: boolean) => {
    if (focusedRef.current !== focused) {
      focusedRef.current = focused;
      onInputFocusChange?.(focused);
    }
  };

  useEffect(() => {
    return () => {
      if (focusedRef.current) {
        focusedRef.current = false;
        onInputFocusChange?.(false);
      }
    };
  }, [onInputFocusChange]);

  // Pause clock timers when frozen; align to minute boundaries when seconds are hidden
  useEffect(() => {
    if (frozen) return;
    setNow(new Date());

    if (heroClock.showSeconds) {
      const id = window.setInterval(() => {
        setNow(new Date());
      }, 1000);
      return () => window.clearInterval(id);
    }

    let timer = 0;
    const scheduleNextMinute = () => {
      const current = new Date();
      setNow(current);
      const msUntilNextMin = Math.max(250, 60_000 - (current.getTime() % 60_000) + 20);
      timer = window.setTimeout(scheduleNextMinute, msUntilNextMin);
    };
    const msUntilFirst = Math.max(250, 60_000 - (Date.now() % 60_000) + 20);
    timer = window.setTimeout(scheduleNextMinute, msUntilFirst);
    return () => window.clearTimeout(timer);
  }, [heroClock.showSeconds, frozen]);

  const hours = String(now.getHours()).padStart(2, '0');
  const minutes = String(now.getMinutes()).padStart(2, '0');
  const seconds = String(now.getSeconds()).padStart(2, '0');
  const greeting = useMemo(() => getSmartVietnameseGreeting(now.getHours()), [now]);
  const dateLabel = useMemo(() => formatVietnameseDate(now), [now]);
  const dayProgress = useMemo(() => getDayProgressPercent(now), [now]);

  const visibleCountdowns = useMemo(
    () => (heroClock.countdowns ?? []).slice(0, 3),
    [heroClock.countdowns],
  );
  const fontPreset = FONT_PRESETS[heroClock.font] ?? FONT_PRESETS.liquid;

  const openAddForm = (e: React.MouseEvent) => {
    e.stopPropagation();
    setDraftTitle('');
    setDraftDate(defaultTargetIsoDate(14));
    const used = new Set(visibleCountdowns.map((c) => c.accent));
    const nextAccent = ACCENTS.find((a) => !used.has(a)) ?? 'sky';
    setDraftAccent(nextAccent);
    setAdding(true);
    window.requestAnimationFrame(() => {
      titleInputRef.current?.focus();
    });
  };

  const closeAddForm = () => {
    setAdding(false);
    setInputFocus(false);
  };

  const handleSubmitCountdown = (e: React.FormEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const cleanTitle = draftTitle.trim();
    if (!cleanTitle || !draftDate) return;
    const item: CountdownItem = {
      id: `cd-${Date.now()}`,
      title: cleanTitle.slice(0, 32),
      targetDate: draftDate,
      accent: draftAccent,
    };
    const nextList = [...(heroClock.countdowns ?? []).slice(0, 2), item];
    onUpdateHeroClock({ countdowns: nextList });
    closeAddForm();
  };

  const handleRemoveCountdown = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const nextList = (heroClock.countdowns ?? []).filter((c) => c.id !== id);
    onUpdateHeroClock({ countdowns: nextList });
  };

  const handleFormFocus = () => {
    setInputFocus(true);
  };

  const handleFormBlur = (e: React.FocusEvent<HTMLFormElement>) => {
    const nextTarget = e.relatedTarget as Node | null;
    if (formRef.current && nextTarget && formRef.current.contains(nextTarget)) {
      return;
    }
    setInputFocus(false);
  };

  const heroTextColor = isLight ? '#0F172A' : '#F8FAFC';
  const heroTextShadow = isLight
    ? '0 1px 2px rgba(255, 255, 255, 0.78), 0 4px 18px rgba(255, 255, 255, 0.62), 0 0 1px rgba(15, 23, 42, 0.16)'
    : '0 1px 3px rgba(0, 0, 0, 0.62), 0 6px 26px rgba(0, 0, 0, 0.48), 0 12px 40px rgba(0, 0, 0, 0.24)';

  const glassPillStyle: React.CSSProperties = isLight
    ? {
        background:
          'linear-gradient(150deg, rgba(255, 255, 255, 0.68) 0%, rgba(244, 248, 252, 0.54) 100%)',
        border: '1px solid rgba(255, 255, 255, 0.86)',
        boxShadow:
          '0 8px 22px -10px rgba(15, 23, 42, 0.18), inset 0 1px 0 rgba(255, 255, 255, 0.94)',
        color: '#0F172A',
      }
    : {
        background:
          'linear-gradient(150deg, rgba(18, 24, 38, 0.56) 0%, rgba(10, 14, 24, 0.46) 100%)',
        border: '1px solid rgba(255, 255, 255, 0.18)',
        boxShadow:
          '0 10px 24px -10px rgba(0, 0, 0, 0.48), inset 0 1px 0 rgba(255, 255, 255, 0.26)',
        color: '#F8FAFC',
      };

  const chipStyle: React.CSSProperties = isLight
    ? {
        background: 'rgba(255, 255, 255, 0.64)',
        border: '1px solid rgba(255, 255, 255, 0.85)',
        boxShadow:
          '0 5px 14px -8px rgba(15, 23, 42, 0.18), inset 0 1px 0 rgba(255, 255, 255, 0.9)',
        color: '#0F172A',
      }
    : {
        background: 'rgba(15, 20, 34, 0.54)',
        border: '1px solid rgba(255, 255, 255, 0.16)',
        boxShadow:
          '0 6px 16px -8px rgba(0, 0, 0, 0.45), inset 0 1px 0 rgba(255, 255, 255, 0.2)',
        color: '#F8FAFC',
      };

  const subTextColor = isLight ? 'rgba(15, 23, 42, 0.72)' : 'rgba(248, 250, 252, 0.78)';
  const mutedTextColor = isLight ? 'rgba(15, 23, 42, 0.54)' : 'rgba(248, 250, 252, 0.58)';

  return (
    <div className="relative w-full h-full flex flex-col items-center justify-center px-3 py-1 select-none group">
      {/* Subtle floating drag grip when layout is unlocked */}
      {!locked && (
        <div
          aria-hidden="true"
          className="absolute top-0.5 left-1/2 -translate-x-1/2 px-2 py-0.5 rounded-full opacity-0 group-hover:opacity-80 transition-opacity duration-200 pointer-events-none flex items-center"
          style={glassPillStyle}
        >
          <GripHorizontal className="w-3.5 h-3.5 opacity-75" />
        </div>
      )}

      {/* Sculpted Editorial Clock Digits */}
      <div
        className={`flex items-baseline justify-center leading-none tabular-nums ${fontPreset.className}`}
        style={{
          ...fontPreset.style,
          color: heroTextColor,
          textShadow: heroTextShadow,
          fontSize: heroClock.showSeconds ? '68px' : '76px',
          lineHeight: 0.96,
        }}
      >
        <span>{hours}</span>
        <span className="mx-0.5 opacity-80">:</span>
        <span>{minutes}</span>
        {heroClock.showSeconds && (
          <span
            className="ml-1.5 font-semibold opacity-72"
            style={{ fontSize: '24px', letterSpacing: '0em' }}
          >
            {seconds}
          </span>
        )}
      </div>

      {/* Delicate Liquid Glass Pill Bar: Smart Greeting + Vietnamese Date + Day Progress */}
      <div
        className="mt-2.5 px-3.5 h-[28px] rounded-full flex items-center gap-2.5 max-w-full"
        style={glassPillStyle}
      >
        {heroClock.showGreeting && (
          <>
            <span className="text-[11.5px] font-semibold tracking-tight whitespace-nowrap">
              {greeting}
            </span>
            <span
              className="w-[3px] h-[3px] rounded-full flex-shrink-0"
              style={{ backgroundColor: mutedTextColor }}
            />
          </>
        )}

        <span
          className="text-[11.5px] font-medium whitespace-nowrap"
          style={{ color: subTextColor }}
        >
          {dateLabel}
        </span>

        {heroClock.showDayProgress && (
          <>
            <span
              className="w-[1px] h-3 flex-shrink-0"
              style={{
                backgroundColor: isLight
                  ? 'rgba(15, 23, 42, 0.16)'
                  : 'rgba(255, 255, 255, 0.2)',
              }}
            />
            <div
              className="flex items-center gap-1.5 flex-shrink-0"
              title={`Đã qua ${dayProgress.toFixed(1)}% của ngày hôm nay`}
            >
              <div
                className="w-12 h-[4px] rounded-full overflow-hidden"
                style={{
                  backgroundColor: isLight
                    ? 'rgba(15, 23, 42, 0.12)'
                    : 'rgba(255, 255, 255, 0.16)',
                }}
              >
                <div
                  className="h-full rounded-full transition-all duration-700"
                  style={{
                    width: `${Math.max(4, dayProgress)}%`,
                    background: isLight
                      ? 'linear-gradient(90deg, #0EA5E9 0%, #6366F1 100%)'
                      : 'linear-gradient(90deg, #38BDF8 0%, #A78BFA 100%)',
                  }}
                />
              </div>
              <span
                className="text-[10px] font-semibold tabular-nums"
                style={{ color: mutedTextColor }}
              >
                {Math.round(dayProgress)}%
              </span>
            </div>
          </>
        )}
      </div>

      {/* Interactive Countdown Chips or Inline Add Form */}
      <div
        className="mt-2 min-h-[30px] w-full flex items-center justify-center"
        data-no-drag="true"
      >
        <AnimatePresence mode="wait" initial={false}>
          {!adding ? (
            <motion.div
              key="chips"
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.16 }}
              className="flex items-center justify-center flex-wrap gap-1.5 max-w-full"
            >
              {visibleCountdowns.map((item) => {
                const days = getDaysUntil(item.targetDate, now);
                const token = ACCENT_TOKENS[item.accent] ?? ACCENT_TOKENS.sky;
                return (
                  <div
                    key={item.id}
                    className="group/chip relative h-[26px] pl-2.5 pr-2 rounded-full flex items-center gap-1.5 max-w-[230px] transition-transform duration-150 hover:scale-[1.02]"
                    style={{
                      ...chipStyle,
                      background: isLight
                        ? `linear-gradient(135deg, rgba(255,255,255,0.72) 0%, ${token.lightTint} 100%)`
                        : `linear-gradient(135deg, rgba(15,20,34,0.62) 0%, ${token.darkTint} 100%)`,
                    }}
                    title={`${item.title} (${item.targetDate})`}
                  >
                    <span
                      className="w-[6px] h-[6px] rounded-full flex-shrink-0"
                      style={{
                        backgroundColor: token.dot,
                        boxShadow: `0 0 8px ${token.ring}`,
                      }}
                    />
                    <span className="text-[10.5px] font-semibold tabular-nums whitespace-nowrap">
                      {formatDaysChip(days)}
                    </span>
                    <span
                      className="text-[10.5px] truncate opacity-80"
                      style={{ maxWidth: 132 }}
                    >
                      • {item.title}
                    </span>
                    <button
                      type="button"
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => handleRemoveCountdown(item.id, e)}
                      aria-label={`Xóa ${item.title}`}
                      title="Xóa đếm ngược"
                      className="w-4 h-4 -mr-0.5 rounded-full flex items-center justify-center opacity-0 group-hover/chip:opacity-100 transition-opacity cursor-pointer hover:bg-black/15"
                    >
                      <X className="w-2.5 h-2.5" />
                    </button>
                  </div>
                );
              })}

              {visibleCountdowns.length < 3 && (
                <button
                  type="button"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={openAddForm}
                  aria-label="Thêm mục tiêu đếm ngược"
                  title="Thêm mục tiêu đếm ngược"
                  className="h-[26px] px-2 rounded-full flex items-center gap-1 text-[10.5px] font-semibold cursor-pointer transition-transform duration-150 hover:scale-105 active:scale-95"
                  style={chipStyle}
                >
                  <Plus className="w-3 h-3" />
                  {visibleCountdowns.length === 0 && <span>Đếm ngược</span>}
                </button>
              )}
            </motion.div>
          ) : (
            <motion.form
              ref={formRef}
              key="add-form"
              initial={{ opacity: 0, scale: 0.96 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.96 }}
              transition={{ duration: 0.16 }}
              onSubmit={handleSubmitCountdown}
              onFocus={handleFormFocus}
              onBlur={handleFormBlur}
              onPointerDown={(e) => e.stopPropagation()}
              className="h-[30px] px-2 rounded-full flex items-center gap-1.5 max-w-full"
              style={glassPillStyle}
            >
              <input
                ref={titleInputRef}
                type="text"
                value={draftTitle}
                onChange={(e) => setDraftTitle(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.stopPropagation();
                    closeAddForm();
                  }
                }}
                placeholder="Tên mục tiêu..."
                maxLength={32}
                className={`w-[126px] bg-transparent text-[11px] font-medium px-1.5 focus:outline-none ${
                  isLight
                    ? 'text-[#0F172A] placeholder:text-[#0F172A]/45'
                    : 'text-white placeholder:text-white/45'
                }`}
              />

              <input
                type="date"
                value={draftDate}
                onChange={(e) => setDraftDate(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.stopPropagation();
                    closeAddForm();
                  }
                }}
                className={`w-[104px] bg-transparent text-[10.5px] font-medium tabular-nums focus:outline-none cursor-pointer ${
                  isLight ? 'text-[#0F172A]' : 'text-slate-100 [color-scheme:dark]'
                }`}
              />

              {/* Accent color selector dots */}
              <div className="flex items-center gap-1 px-0.5">
                {ACCENTS.map((acc) => {
                  const selected = draftAccent === acc;
                  return (
                    <button
                      key={acc}
                      type="button"
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={() => setDraftAccent(acc)}
                      aria-label={`Chọn màu ${acc}`}
                      className="w-3 h-3 rounded-full cursor-pointer transition-transform"
                      style={{
                        backgroundColor: ACCENT_TOKENS[acc].dot,
                        transform: selected ? 'scale(1.22)' : 'scale(0.92)',
                        boxShadow: selected
                          ? `0 0 0 1.5px ${isLight ? '#0F172A' : '#FFFFFF'}`
                          : 'none',
                      }}
                    />
                  );
                })}
              </div>

              <button
                type="submit"
                disabled={!draftTitle.trim() || !draftDate}
                aria-label="Lưu mục tiêu"
                className="w-5 h-5 rounded-full flex items-center justify-center bg-sky-500 text-white disabled:opacity-35 cursor-pointer hover:bg-sky-400 transition-colors"
              >
                <Check className="w-3 h-3" />
              </button>

              <button
                type="button"
                onClick={closeAddForm}
                aria-label="Hủy"
                className={`w-5 h-5 rounded-full flex items-center justify-center cursor-pointer transition-colors ${
                  isLight ? 'hover:bg-slate-900/10' : 'hover:bg-white/15'
                }`}
              >
                <X className="w-3 h-3" />
              </button>
            </motion.form>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
});
