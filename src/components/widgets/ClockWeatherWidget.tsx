import React, { useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  CloudSun,
  Droplets,
  MapPin,
  RefreshCw,
  Thermometer,
  Wind,
} from 'lucide-react';
import type { ResolvedTheme, WeatherState } from '../../lib/types';
import { describeWmoWeather, type WeatherCategory } from '../../lib/formatters';

export interface ClockWeatherWidgetProps {
  weather: WeatherState | null;
  theme: ResolvedTheme;
  onRefreshWeather: () => void;
  compactClockMode?: boolean;
  frozen?: boolean;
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

const CALENDAR_WEEKDAYS = ['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN'];

function formatVietnameseDate(date: Date): string {
  const weekday = VI_WEEKDAYS[date.getDay()];
  const day = date.getDate();
  const month = date.getMonth() + 1;
  return `${weekday}, ${day} Tháng ${month}`;
}

function formatHourLabel(iso: string): string {
  const match = iso.match(/T(\d{2}):(\d{2})/);
  if (match) {
    return `${match[1]}:${match[2]}`;
  }
  const parsed = new Date(iso);
  if (!Number.isNaN(parsed.getTime())) {
    return `${String(parsed.getHours()).padStart(2, '0')}:00`;
  }
  return '--:--';
}

function formatCompactHourLabel(iso: string): string {
  const match = iso.match(/T(\d{2}):\d{2}/);
  if (match) {
    return `${match[1]}h`;
  }
  const parsed = new Date(iso);
  if (!Number.isNaN(parsed.getTime())) {
    return `${String(parsed.getHours()).padStart(2, '0')}h`;
  }
  return '--h';
}

interface WeatherSceneProps {
  category: WeatherCategory;
  size?: number;
  isLight: boolean;
  hovered?: boolean;
}

const HOVER_SPRING = { type: 'spring' as const, stiffness: 260, damping: 20 };

function WeatherMicroScene({
  category,
  size = 48,
  isLight,
  hovered = false,
}: WeatherSceneProps) {
  const cloudFill = isLight ? 'rgba(255, 255, 255, 0.92)' : 'rgba(226, 232, 240, 0.88)';
  const cloudStroke = isLight ? 'rgba(148, 163, 184, 0.35)' : 'rgba(255, 255, 255, 0.25)';

  if (category === 'sun') {
    return (
      <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true" className="flex-shrink-0 overflow-visible">
        <defs>
          <radialGradient id="cw-sun-core" cx="40%" cy="35%" r="65%">
            <stop offset="0%" stopColor="#FDE047" />
            <stop offset="55%" stopColor="#F59E0B" />
            <stop offset="100%" stopColor="#EA580C" />
          </radialGradient>
        </defs>
        <motion.g
          style={{ transformOrigin: '24px 24px' }}
          animate={{ rotate: hovered ? 32 : 0 }}
          transition={HOVER_SPRING}
        >
          {Array.from({ length: 8 }, (_, idx) => {
            const angle = idx * 45;
            return (
              <line
                key={idx}
                x1="24"
                y1="4"
                x2="24"
                y2="9.5"
                stroke="#F59E0B"
                strokeWidth="2.4"
                strokeLinecap="round"
                transform={`rotate(${angle} 24 24)`}
              />
            );
          })}
        </motion.g>
        <motion.circle
          cx="24"
          cy="24"
          r="11"
          fill="url(#cw-sun-core)"
          animate={{ scale: hovered ? 1.07 : 1 }}
          transition={HOVER_SPRING}
        />
      </svg>
    );
  }

  if (category === 'moon') {
    const moonUid = isLight ? 'cw-moon-light' : 'cw-moon-dark';
    return (
      <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true" className="flex-shrink-0">
        <defs>
          <linearGradient id={moonUid} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor={isLight ? '#F59E0B' : '#FEF08A'} />
            <stop offset="100%" stopColor={isLight ? '#6366F1' : '#93C5FD'} />
          </linearGradient>
        </defs>
        <motion.path
          d="M28.5 11.5A12.5 12.5 0 1 0 37 29.8a10 10 0 0 1-8.5-18.3Z"
          fill={`url(#${moonUid})`}
          animate={{ rotate: hovered ? -8 : 0 }}
          transition={HOVER_SPRING}
          style={{ transformOrigin: '24px 24px' }}
        />
        {[
          { x: 34, y: 12, r: 1.8 },
          { x: 39, y: 20, r: 1.4 },
          { x: 13, y: 14, r: 1.3 },
        ].map((star, idx) => (
          <motion.circle
            key={idx}
            cx={star.x}
            cy={star.y}
            r={star.r}
            fill={isLight ? '#D97706' : '#FDE68A'}
            animate={{ scale: hovered ? 1.25 : 1, opacity: hovered ? 1 : 0.78 }}
            transition={HOVER_SPRING}
          />
        ))}
      </svg>
    );
  }

  if (category === 'partlyCloudy') {
    return (
      <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true" className="flex-shrink-0">
        <defs>
          <radialGradient id="cw-pc-sun" cx="40%" cy="35%" r="65%">
            <stop offset="0%" stopColor="#FDE047" />
            <stop offset="100%" stopColor="#F59E0B" />
          </radialGradient>
        </defs>
        <motion.g
          animate={{ rotate: hovered ? 28 : 0 }}
          transition={HOVER_SPRING}
          style={{ transformOrigin: '17px 17px' }}
        >
          {Array.from({ length: 8 }, (_, idx) => (
            <line
              key={idx}
              x1="17"
              y1="5"
              x2="17"
              y2="8"
              stroke="#F59E0B"
              strokeWidth="2"
              strokeLinecap="round"
              transform={`rotate(${idx * 45} 17 17)`}
            />
          ))}
        </motion.g>
        <circle cx="17" cy="17" r="7.5" fill="url(#cw-pc-sun)" />
        <motion.path
          d="M15 35h19.5a6.5 6.5 0 0 0 .9-12.9A8.5 8.5 0 0 0 19 20.5a6.8 6.8 0 0 0-4 14.5Z"
          fill={cloudFill}
          stroke={cloudStroke}
          strokeWidth="1.2"
          animate={{ x: hovered ? 2.5 : 0 }}
          transition={HOVER_SPRING}
        />
      </svg>
    );
  }

  if (category === 'rain' || category === 'storm') {
    const isStorm = category === 'storm';
    return (
      <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true" className="flex-shrink-0">
        <motion.path
          d="M13 28.5h22a6.2 6.2 0 0 0 .8-12.3A8.2 8.2 0 0 0 20 14.5a6.5 6.5 0 0 0-7 14Z"
          fill={isStorm ? (isLight ? '#64748B' : '#94A3B8') : cloudFill}
          stroke={cloudStroke}
          strokeWidth="1.2"
          animate={{ x: hovered ? 1.8 : 0 }}
          transition={HOVER_SPRING}
        />
        {[17, 24, 31].map((rx, idx) => (
          <motion.line
            key={rx}
            x1={rx}
            y1="31"
            x2={rx - 2.5}
            y2="38"
            stroke="#38BDF8"
            strokeWidth="2.1"
            strokeLinecap="round"
            animate={{ y: hovered ? 2.5 : 0, opacity: hovered ? 1 : 0.82 }}
            transition={{ ...HOVER_SPRING, delay: idx * 0.04 }}
          />
        ))}
        {isStorm && (
          <motion.path
            d="M25.5 26L21 33h4l-1.5 6.5 5.5-8h-3.8l1.8-5.5Z"
            fill="#FACC15"
            animate={{ scale: hovered ? 1.08 : 1 }}
            transition={HOVER_SPRING}
            style={{ transformOrigin: '25px 32px' }}
          />
        )}
      </svg>
    );
  }

  if (category === 'fog') {
    const lineColor = isLight ? 'rgba(71, 85, 105, 0.7)' : 'rgba(226, 232, 240, 0.75)';
    return (
      <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true" className="flex-shrink-0">
        {[16, 23, 30].map((y, idx) => (
          <motion.line
            key={y}
            x1="10"
            y1={y}
            x2="38"
            y2={y}
            stroke={lineColor}
            strokeWidth="3"
            strokeLinecap="round"
            animate={{ x: hovered ? (idx % 2 === 0 ? 2.5 : -2.5) : 0 }}
            transition={HOVER_SPRING}
          />
        ))}
      </svg>
    );
  }

  // cloudy
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true" className="flex-shrink-0">
      <motion.path
        d="M17 26h17a5 5 0 0 0 .5-10A6.8 6.8 0 0 0 21 15a5.5 5.5 0 0 0-4 11Z"
        fill={isLight ? 'rgba(203, 213, 225, 0.75)' : 'rgba(148, 163, 184, 0.5)'}
        animate={{ x: hovered ? -2 : 0 }}
        transition={HOVER_SPRING}
      />
      <motion.path
        d="M12 34h22.5a6.2 6.2 0 0 0 .7-12.3A8 8 0 0 0 20 20a6.4 6.4 0 0 0-8 14Z"
        fill={cloudFill}
        stroke={cloudStroke}
        strokeWidth="1.2"
        animate={{ x: hovered ? 2.5 : 0 }}
        transition={HOVER_SPRING}
      />
    </svg>
  );
}

interface CalendarCell {
  date: Date;
  inMonth: boolean;
  isToday: boolean;
}

function buildCalendarGrid(year: number, monthIndex: number, today: Date): CalendarCell[] {
  const firstDay = new Date(year, monthIndex, 1);
  const startOffset = (firstDay.getDay() + 6) % 7;
  const daysInMonth = new Date(year, monthIndex + 1, 0).getDate();
  const prevMonthDays = new Date(year, monthIndex, 0).getDate();

  const totalCells = startOffset + daysInMonth > 35 ? 42 : 35;
  const cells: CalendarCell[] = [];

  for (let i = 0; i < totalCells; i += 1) {
    let cellDate: Date;
    let inMonth = false;
    if (i < startOffset) {
      const dayNum = prevMonthDays - startOffset + i + 1;
      cellDate = new Date(year, monthIndex - 1, dayNum);
    } else if (i < startOffset + daysInMonth) {
      const dayNum = i - startOffset + 1;
      cellDate = new Date(year, monthIndex, dayNum);
      inMonth = true;
    } else {
      const dayNum = i - (startOffset + daysInMonth) + 1;
      cellDate = new Date(year, monthIndex + 1, dayNum);
    }

    const isToday =
      cellDate.getFullYear() === today.getFullYear() &&
      cellDate.getMonth() === today.getMonth() &&
      cellDate.getDate() === today.getDate();

    cells.push({ date: cellDate, inMonth, isToday });
  }

  return cells;
}

/**
 * iOS Lock Screen clock, Open-Meteo hover-reactive weather scenes, and interactive mini Vietnamese calendar.
 */
export const ClockWeatherWidget = React.memo(function ClockWeatherWidget({
  weather,
  theme,
  onRefreshWeather,
  compactClockMode = false,
  frozen = false,
}: ClockWeatherWidgetProps) {
  const isLight = theme === 'light';
  const [now, setNow] = useState<Date>(() => new Date());
  const [showCalendar, setShowCalendar] = useState(false);
  const [spinning, setSpinning] = useState(false);
  const [sceneHovered, setSceneHovered] = useState(false);
  const [viewMonth, setViewMonth] = useState(() => {
    const d = new Date();
    return { year: d.getFullYear(), month: d.getMonth() };
  });
  const [selectedDayKey, setSelectedDayKey] = useState<string | null>(null);

  useEffect(() => {
    if (frozen) return;
    setNow(new Date());
    const intervalMs = compactClockMode ? 30000 : 1000;
    const id = window.setInterval(() => {
      setNow(new Date());
    }, intervalMs);
    return () => window.clearInterval(id);
  }, [compactClockMode, frozen]);

  const hours = String(now.getHours()).padStart(2, '0');
  const minutes = String(now.getMinutes()).padStart(2, '0');
  const secondsEven = now.getSeconds() % 2 === 0;
  const todayKey = `${now.getFullYear()}-${now.getMonth()}-${now.getDate()}`;
  const dateLabel = useMemo(() => formatVietnameseDate(now), [todayKey]);

  const weatherMeta = useMemo(() => {
    if (!weather) return null;
    return describeWmoWeather(weather.weatherCode, weather.isDay);
  }, [weather]);

  const hourlySlots = useMemo(() => {
    if (!weather?.hourly?.length) return [];
    return weather.hourly.slice(0, compactClockMode ? 6 : 4);
  }, [weather, compactClockMode]);

  const calendarCells = useMemo(() => {
    if (!showCalendar) return [];
    return buildCalendarGrid(viewMonth.year, viewMonth.month, new Date(now.getFullYear(), now.getMonth(), now.getDate()));
  }, [showCalendar, viewMonth.year, viewMonth.month, todayKey]);

  const textSecondary = isLight ? 'text-[#0F172A]/72' : 'text-slate-200/76';
  const textMuted = isLight ? 'text-[#0F172A]/54' : 'text-slate-200/54';
  const pillClass = isLight
    ? 'bg-white/52 hover:bg-white/78 border-white/80 text-[#0F172A]'
    : 'bg-white/10 hover:bg-white/20 border-white/18 text-slate-100';
  const subCardClass = isLight
    ? 'bg-white/38 border-white/65'
    : 'bg-white/[0.07] border-white/12';

  const handleRefresh = (e: React.MouseEvent) => {
    e.stopPropagation();
    setSpinning(true);
    onRefreshWeather();
    window.setTimeout(() => setSpinning(false), 700);
  };

  const shiftMonth = (delta: number) => {
    setViewMonth((prev) => {
      const next = new Date(prev.year, prev.month + delta, 1);
      return { year: next.getFullYear(), month: next.getMonth() };
    });
  };

  return (
    <div
      className="w-full h-full px-4 py-3 flex flex-col justify-between overflow-hidden select-none"
      onPointerEnter={() => setSceneHovered(true)}
      onPointerLeave={() => setSceneHovered(false)}
    >
      <AnimatePresence mode="wait" initial={false}>
        {!showCalendar ? (
          <motion.div
            key="clock-weather"
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
            className="w-full h-full flex flex-col justify-between"
          >
            {compactClockMode ? (
              <>
                {/* Compact Weather-First Header when HeroClock is visible */}
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span
                      className={`h-6 px-2.5 rounded-full border text-[10.5px] font-semibold inline-flex items-center gap-1.5 truncate ${subCardClass}`}
                    >
                      <span
                        className="w-1.5 h-1.5 rounded-full flex-shrink-0"
                        style={{
                          backgroundColor:
                            weatherMeta?.category === 'rain' || weatherMeta?.category === 'storm'
                              ? '#38BDF8'
                              : weatherMeta?.category === 'moon'
                                ? '#A78BFA'
                                : '#F59E0B',
                        }}
                      />
                      <span className="truncate">
                        {weatherMeta ? weatherMeta.label : 'Thời tiết'}
                      </span>
                    </span>
                    {weather && (
                      <span
                        className={`text-[10.5px] font-medium inline-flex items-center gap-0.5 truncate ${textMuted}`}
                      >
                        <MapPin className="w-2.5 h-2.5 flex-shrink-0" />
                        <span className="truncate">{weather.cityName}</span>
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5 flex-shrink-0" data-no-drag="true">
                    <motion.button
                      type="button"
                      whileTap={{ scale: 0.94 }}
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation();
                        setViewMonth({ year: now.getFullYear(), month: now.getMonth() });
                        setShowCalendar(true);
                      }}
                      className={`h-7 px-2.5 rounded-full border text-[11px] font-semibold flex items-center gap-1 cursor-pointer transition-colors ${pillClass}`}
                      title="Xem lịch tháng"
                    >
                      <CalendarDays className="w-3.5 h-3.5" />
                      <span>Lịch</span>
                    </motion.button>

                    <motion.button
                      type="button"
                      whileTap={{ scale: 0.92 }}
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={handleRefresh}
                      aria-label="Làm mới thời tiết"
                      title="Làm mới thời tiết"
                      className={`w-7 h-7 rounded-full border flex items-center justify-center cursor-pointer transition-colors ${pillClass}`}
                    >
                      <RefreshCw
                        className={`w-3.5 h-3.5 transition-transform duration-500 ${
                          spinning ? 'rotate-180' : ''
                        }`}
                      />
                    </motion.button>
                  </div>
                </div>

                {/* Expanded Hero Weather Micro-Scene & Metrics */}
                {weather && weatherMeta ? (
                  <div
                    className={`rounded-2xl border px-3 py-2 flex items-center justify-between gap-2 ${subCardClass}`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <WeatherMicroScene
                        category={weatherMeta.category}
                        size={56}
                        isLight={isLight}
                        hovered={sceneHovered}
                      />
                      <div className="min-w-0">
                        <div className="text-[28px] font-bold leading-none tracking-tight tabular-nums">
                          {weather.tempC.toFixed(1)}°
                        </div>
                        <div className={`text-[10.5px] font-medium truncate mt-1 ${textMuted}`}>
                          {dateLabel}
                        </div>
                      </div>
                    </div>

                    <div
                      className={`flex flex-col items-end gap-1 text-[10.5px] font-medium tabular-nums flex-shrink-0 ${textSecondary}`}
                    >
                      <span className="inline-flex items-center gap-1">
                        <Thermometer className="w-3 h-3 text-amber-500" />
                        Cảm giác {Math.round(weather.feelsLikeC)}°
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <Droplets className="w-3 h-3 text-sky-500" />
                        Ẩm {Math.round(weather.humidity)}%
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <Wind className="w-3 h-3 text-teal-500" />
                        {Math.round(weather.windKmh)} km/h
                      </span>
                    </div>
                  </div>
                ) : (
                  <div
                    className={`rounded-2xl border px-3 py-3.5 flex items-center justify-between ${subCardClass}`}
                  >
                    <div className="flex items-center gap-2">
                      <CloudSun className="w-5 h-5 opacity-70" />
                      <span className={`text-[12px] ${textSecondary}`}>
                        Đang cập nhật thời tiết...
                      </span>
                    </div>
                    <button
                      type="button"
                      data-no-drag="true"
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={handleRefresh}
                      className={`px-2.5 py-1 rounded-full border text-[11px] font-medium cursor-pointer ${pillClass}`}
                    >
                      Thử lại
                    </button>
                  </div>
                )}

                {/* Expanded 6-Hour Forecast Strip */}
                <div className="grid grid-cols-6 gap-1">
                  {hourlySlots.length > 0
                    ? hourlySlots.map((slot) => {
                        const desc = describeWmoWeather(slot.weatherCode, slot.isDay);
                        return (
                          <div
                            key={slot.timeIso}
                            className={`rounded-xl border px-1 py-1.5 flex flex-col items-center justify-between gap-0.5 ${subCardClass}`}
                          >
                            <div className={`text-[10px] font-medium tabular-nums ${textMuted}`}>
                              {formatCompactHourLabel(slot.timeIso)}
                            </div>
                            <WeatherMicroScene
                              category={desc.category}
                              size={20}
                              isLight={isLight}
                            />
                            <div className="text-[11px] font-bold tabular-nums leading-tight">
                              {Math.round(slot.tempC)}°
                            </div>
                          </div>
                        );
                      })
                    : Array.from({ length: 6 }, (_, idx) => (
                        <div
                          key={idx}
                          className={`rounded-xl border px-1 py-2 text-center text-[10px] ${subCardClass} ${textMuted}`}
                        >
                          --h
                        </div>
                      ))}
                </div>
              </>
            ) : (
              <>
                {/* Top Row: iOS Lock Screen Clock + Controls */}
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-baseline gap-0.5 leading-none tracking-tight font-bold text-[36px] tabular-nums">
                      <span>{hours}</span>
                      <span
                        className="transition-opacity duration-300"
                        style={{ opacity: secondsEven ? 1 : 0.38 }}
                      >
                        :
                      </span>
                      <span>{minutes}</span>
                      <span className={`ml-1.5 text-[11px] font-semibold ${textMuted}`}>
                        {String(now.getSeconds()).padStart(2, '0')}
                      </span>
                    </div>
                    <div className={`text-[12px] font-medium mt-0.5 truncate ${textSecondary}`}>
                      {dateLabel}
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 flex-shrink-0" data-no-drag="true">
                    <motion.button
                      type="button"
                      whileTap={{ scale: 0.94 }}
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation();
                        setViewMonth({ year: now.getFullYear(), month: now.getMonth() });
                        setShowCalendar(true);
                      }}
                      className={`h-7 px-2.5 rounded-full border text-[11px] font-semibold flex items-center gap-1 cursor-pointer transition-colors ${pillClass}`}
                      title="Xem lịch tháng"
                    >
                      <CalendarDays className="w-3.5 h-3.5" />
                      <span>Lịch</span>
                    </motion.button>

                    <motion.button
                      type="button"
                      whileTap={{ scale: 0.92 }}
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={handleRefresh}
                      aria-label="Làm mới thời tiết"
                      title="Làm mới thời tiết"
                      className={`w-7 h-7 rounded-full border flex items-center justify-center cursor-pointer transition-colors ${pillClass}`}
                    >
                      <RefreshCw
                        className={`w-3.5 h-3.5 transition-transform duration-500 ${
                          spinning ? 'rotate-180' : ''
                        }`}
                      />
                    </motion.button>
                  </div>
                </div>

                {/* Middle Row: Weather Micro-Scene & Stats */}
                {weather && weatherMeta ? (
                  <div
                    className={`rounded-2xl border px-3 py-2 flex items-center justify-between gap-2 ${subCardClass}`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <WeatherMicroScene
                        category={weatherMeta.category}
                        size={46}
                        isLight={isLight}
                        hovered={sceneHovered}
                      />
                      <div className="min-w-0">
                        <div className="flex items-baseline gap-1.5">
                          <span className="text-[22px] font-bold leading-none tabular-nums">
                            {weather.tempC.toFixed(1)}°
                          </span>
                          <span className={`text-[11px] font-medium truncate ${textSecondary}`}>
                            {weatherMeta.label}
                          </span>
                        </div>
                        <div className={`text-[10.5px] truncate mt-1 ${textMuted}`}>
                          {weather.cityName} · Cảm giác {Math.round(weather.feelsLikeC)}°
                        </div>
                      </div>
                    </div>

                    <div className={`flex flex-col items-end gap-1 text-[10.5px] font-medium tabular-nums flex-shrink-0 ${textSecondary}`}>
                      <span className="inline-flex items-center gap-1">
                        <Droplets className="w-3 h-3 text-sky-500" />
                        {Math.round(weather.humidity)}%
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <Wind className="w-3 h-3 text-teal-500" />
                        {Math.round(weather.windKmh)} km/h
                      </span>
                    </div>
                  </div>
                ) : (
                  <div
                    className={`rounded-2xl border px-3 py-3 flex items-center justify-between ${subCardClass}`}
                  >
                    <div className="flex items-center gap-2">
                      <CloudSun className="w-5 h-5 opacity-70" />
                      <span className={`text-[12px] ${textSecondary}`}>
                        Đang cập nhật thời tiết...
                      </span>
                    </div>
                    <button
                      type="button"
                      data-no-drag="true"
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={handleRefresh}
                      className={`px-2.5 py-1 rounded-full border text-[11px] font-medium cursor-pointer ${pillClass}`}
                    >
                      Thử lại
                    </button>
                  </div>
                )}

                {/* Bottom Row: 4-Slot Hourly Mini Forecast Strip */}
                <div className="grid grid-cols-4 gap-1.5">
                  {hourlySlots.length > 0
                    ? hourlySlots.map((slot) => {
                        const desc = describeWmoWeather(slot.weatherCode, slot.isDay);
                        return (
                          <div
                            key={slot.timeIso}
                            className={`rounded-xl border px-2 py-1.5 flex items-center justify-between gap-1 ${subCardClass}`}
                          >
                            <div className="min-w-0">
                              <div className={`text-[10px] font-medium tabular-nums ${textMuted}`}>
                                {formatHourLabel(slot.timeIso)}
                              </div>
                              <div className="text-[12px] font-bold tabular-nums leading-tight">
                                {Math.round(slot.tempC)}°
                              </div>
                            </div>
                            <WeatherMicroScene category={desc.category} size={22} isLight={isLight} />
                          </div>
                        );
                      })
                    : Array.from({ length: 4 }, (_, idx) => (
                        <div
                          key={idx}
                          className={`rounded-xl border px-2 py-2 text-center text-[10px] ${subCardClass} ${textMuted}`}
                        >
                          --:--
                        </div>
                      ))}
                </div>
              </>
            )}
          </motion.div>
        ) : (
          <motion.div
            key="mini-calendar"
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
            className="w-full h-full flex flex-col justify-between"
          >
            {/* Calendar Header */}
            <div className="flex items-center justify-between gap-2" data-no-drag="true">
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={() => shiftMonth(-1)}
                  aria-label="Tháng trước"
                  className={`w-6 h-6 rounded-full border flex items-center justify-center cursor-pointer ${pillClass}`}
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={() => setViewMonth({ year: now.getFullYear(), month: now.getMonth() })}
                  className="px-1.5 text-[12.5px] font-bold tracking-tight cursor-pointer hover:opacity-80"
                >
                  Tháng {viewMonth.month + 1}, {viewMonth.year}
                </button>
                <button
                  type="button"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={() => shiftMonth(1)}
                  aria-label="Tháng sau"
                  className={`w-6 h-6 rounded-full border flex items-center justify-center cursor-pointer ${pillClass}`}
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>

              <motion.button
                type="button"
                whileTap={{ scale: 0.94 }}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={() => setShowCalendar(false)}
                className={`h-7 px-2.5 rounded-full border text-[11px] font-semibold flex items-center gap-1 cursor-pointer transition-colors ${pillClass}`}
              >
                <CloudSun className="w-3.5 h-3.5" />
                <span>Thời tiết</span>
              </motion.button>
            </div>

            {/* Weekday Header */}
            <div className="grid grid-cols-7 gap-1 text-center">
              {CALENDAR_WEEKDAYS.map((day, idx) => (
                <div
                  key={day}
                  className={`text-[10px] font-semibold ${
                    idx >= 5 ? 'text-rose-500/85' : textMuted
                  }`}
                >
                  {day}
                </div>
              ))}
            </div>

            {/* Days Grid */}
            <div className="grid grid-cols-7 gap-0.5 flex-1 items-center" data-no-drag="true">
              {calendarCells.map((cell) => {
                const key = `${cell.date.getFullYear()}-${cell.date.getMonth()}-${cell.date.getDate()}`;
                const isSelected = selectedDayKey === key && !cell.isToday;
                return (
                  <button
                    key={key}
                    type="button"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={() => setSelectedDayKey(key)}
                    className={`h-[22px] w-full rounded-full text-[11px] font-medium tabular-nums flex items-center justify-center transition-all cursor-pointer ${
                      cell.isToday
                        ? isLight
                          ? 'bg-[#0F172A] text-white font-bold shadow-sm'
                          : 'bg-sky-400 text-slate-950 font-bold shadow-[0_0_12px_rgba(56,189,248,0.5)]'
                        : isSelected
                          ? isLight
                            ? 'bg-white/80 border border-slate-900/20 font-semibold'
                            : 'bg-white/20 border border-white/35 font-semibold'
                          : cell.inMonth
                            ? isLight
                              ? 'hover:bg-white/55 text-[#0F172A]'
                              : 'hover:bg-white/12 text-slate-100'
                            : isLight
                              ? 'text-[#0F172A]/28'
                              : 'text-slate-200/28'
                    }`}
                  >
                    {cell.date.getDate()}
                  </button>
                );
              })}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
});
