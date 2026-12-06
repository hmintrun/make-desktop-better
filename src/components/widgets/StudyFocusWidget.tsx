import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { Check, Flame, Pause, Play, Plus, RotateCcw, Star, Trash2 } from 'lucide-react';
import type {
  PerformanceMode,
  PomodoroDurations,
  PomodoroPhase,
  PomodoroState,
  ResolvedTheme,
  TodoItem,
} from '../../lib/types';
import { formatTimeMmSs } from '../../lib/formatters';
import {
  resetPomodoro,
  switchPomodoroPhase,
  togglePomodoroRunning,
} from '../../lib/pomodoro';

export interface StudyFocusWidgetProps {
  pomodoro: PomodoroState;
  durations: PomodoroDurations;
  todos: TodoItem[];
  theme: ResolvedTheme;
  frozen?: boolean;
  ecoMode?: PerformanceMode;
  onUpdatePomodoro: (next: PomodoroState) => void;
  onUpdateTodos: (next: TodoItem[]) => void;
  onInputFocusChange?: (focused: boolean) => void;
}

const PHASES: { id: PomodoroPhase; label: string }[] = [
  { id: 'focus', label: 'Tập trung' },
  { id: 'shortBreak', label: 'Nghỉ ngắn' },
  { id: 'longBreak', label: 'Nghỉ dài' },
];

const PHASE_COLORS: Record<PomodoroPhase, { top: string; bottom: string; ring: string }> = {
  focus: { top: '#38BDF8', bottom: '#6366F1', ring: '#38BDF8' },
  shortBreak: { top: '#34D399', bottom: '#0D9488', ring: '#10B981' },
  longBreak: { top: '#A78BFA', bottom: '#7C3AED', ring: '#A78BFA' },
};

/** Plays a soft harmonic Web Audio API chime when a Pomodoro phase finishes. */
function playCompletionChime(): void {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const notes = [523.25, 659.25, 783.99];
    const now = ctx.currentTime;

    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + idx * 0.11);
      gain.gain.setValueAtTime(0.0001, now + idx * 0.11);
      gain.gain.exponentialRampToValueAtTime(0.08, now + idx * 0.11 + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.11 + 0.55);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.11);
      osc.stop(now + idx * 0.11 + 0.6);
    });

    window.setTimeout(() => {
      void ctx.close().catch(() => {});
    }, 1200);
  } catch {
    // AudioContext may be unavailable in headless environments
  }
}

interface LiquidWaveGaugeProps {
  remainingSec: number;
  totalSec: number;
  phase: PomodoroPhase;
  running: boolean;
  isLight: boolean;
}

function LiquidWaveGauge({
  remainingSec,
  totalSec,
  phase,
  running,
  isLight,
}: LiquidWaveGaugeProps) {
  const clipId = useId();
  const gradId = useId();
  const ratio = totalSec > 0 ? Math.min(1, Math.max(0, remainingSec / totalSec)) : 1;
  const palette = PHASE_COLORS[phase];

  const size = 64;
  const center = size / 2;
  const r = 27;
  const circ = 2 * Math.PI * r;
  const dashOffset = circ * (1 - ratio);

  // Map ratio [0..1] to inner liquid Y inside circle [center+23 .. center-20]
  const innerTop = center - 20;
  const innerBottom = center + 23;
  const waterY = innerBottom - ratio * (innerBottom - innerTop);

  const wave1Path = `M 0 ${waterY} Q 10 ${waterY - 4} 20 ${waterY} T 40 ${waterY} T 60 ${waterY} T 80 ${waterY} T 100 ${waterY} T 120 ${waterY} L 120 72 L 0 72 Z`;
  const wave2Path = `M 0 ${waterY + 1.5} Q 10 ${waterY + 5} 20 ${waterY + 1.5} T 40 ${waterY + 1.5} T 60 ${waterY + 1.5} T 80 ${waterY + 1.5} T 100 ${waterY + 1.5} T 120 ${waterY + 1.5} L 120 72 L 0 72 Z`;

  return (
    <div className="relative flex-shrink-0 flex items-center justify-center" style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        <defs>
          <clipPath id={clipId}>
            <circle cx={center} cy={center} r={22} />
          </clipPath>
          <linearGradient id={gradId} x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor={palette.top} stopOpacity="0.88" />
            <stop offset="100%" stopColor={palette.bottom} stopOpacity="0.95" />
          </linearGradient>
        </defs>

        {/* Inner orb backdrop */}
        <circle
          cx={center}
          cy={center}
          r={22}
          fill={isLight ? 'rgba(255, 255, 255, 0.45)' : 'rgba(15, 23, 42, 0.45)'}
        />

        {/* Animated sine-wave liquid fill ONLY while timer is actively running; static curved meniscus when idle */}
        <g clipPath={`url(#${clipId})`}>
          {running ? (
            <>
              <motion.g
                key="wave-1-active"
                animate={{ x: [0, -40] }}
                transition={{
                  duration: 2.4,
                  repeat: Infinity,
                  ease: 'linear',
                }}
              >
                <path d={wave1Path} fill={`url(#${gradId})`} />
              </motion.g>
              <motion.g
                key="wave-2-active"
                animate={{ x: [-40, 0] }}
                transition={{
                  duration: 3.2,
                  repeat: Infinity,
                  ease: 'linear',
                }}
                opacity={0.42}
              >
                <path d={wave2Path} fill={palette.top} />
              </motion.g>
            </>
          ) : (
            <>
              <g key="wave-1-idle" transform="translate(-8, 0)">
                <path d={wave1Path} fill={`url(#${gradId})`} />
              </g>
              <g key="wave-2-idle" transform="translate(-22, 0)" opacity={0.42}>
                <path d={wave2Path} fill={palette.top} />
              </g>
            </>
          )}
        </g>

        {/* Outer progress track */}
        <circle
          cx={center}
          cy={center}
          r={r}
          fill="none"
          stroke={isLight ? 'rgba(15, 23, 42, 0.10)' : 'rgba(255, 255, 255, 0.14)'}
          strokeWidth={4}
        />
        <circle
          cx={center}
          cy={center}
          r={r}
          fill="none"
          stroke={palette.ring}
          strokeWidth={4}
          strokeLinecap="round"
          strokeDasharray={circ}
          strokeDashoffset={dashOffset}
          transform={`rotate(-90 ${center} ${center})`}
          style={{ transition: 'stroke-dashoffset 0.35s ease-out' }}
        />
      </svg>
      <span
        className="absolute text-[11px] font-bold tabular-nums drop-shadow-sm pointer-events-none"
        style={{
          color: ratio > 0.48 ? '#FFFFFF' : isLight ? '#0F172A' : '#F8FAFC',
        }}
      >
        {Math.round(ratio * 100)}%
      </span>
    </div>
  );
}

/**
 * Pomodoro liquid sine-wave timer paired with a quick pinnable study To-Do list.
 */
export const StudyFocusWidget = React.memo(function StudyFocusWidget({
  pomodoro,
  durations,
  todos,
  theme,
  frozen = false,
  ecoMode = 'balanced',
  onUpdatePomodoro,
  onUpdateTodos,
  onInputFocusChange,
}: StudyFocusWidgetProps) {
  const isLight = theme === 'light';
  const [draftText, setDraftText] = useState('');
  const inputFocusedRef = useRef(false);

  useEffect(() => {
    return () => {
      if (inputFocusedRef.current) {
        inputFocusedRef.current = false;
        onInputFocusChange?.(false);
      }
    };
  }, [onInputFocusChange]);

  // Detect Pomodoro phase completion to ring Web Audio chime
  const prevSnapshotRef = useRef({
    running: pomodoro.running,
    phase: pomodoro.phase,
    completedToday: pomodoro.completedToday,
    remainingSec: pomodoro.remainingSec,
  });

  useEffect(() => {
    const prev = prevSnapshotRef.current;
    const focusFinished = pomodoro.completedToday > prev.completedToday;
    const breakFinished =
      prev.running &&
      !pomodoro.running &&
      prev.phase !== 'focus' &&
      pomodoro.phase === 'focus' &&
      pomodoro.remainingSec === pomodoro.totalSec;

    if (focusFinished || breakFinished) {
      playCompletionChime();
    }

    prevSnapshotRef.current = {
      running: pomodoro.running,
      phase: pomodoro.phase,
      completedToday: pomodoro.completedToday,
      remainingSec: pomodoro.remainingSec,
    };
  }, [pomodoro]);

  const activeTask = useMemo(
    () => todos.find((t) => t.id === pomodoro.activeTaskId && !t.done) ?? null,
    [todos, pomodoro.activeTaskId],
  );

  const textSecondary = isLight ? 'text-[#0F172A]/72' : 'text-slate-200/76';
  const textMuted = isLight ? 'text-[#0F172A]/52' : 'text-slate-200/52';
  const pillBtn = isLight
    ? 'bg-white/52 hover:bg-white/80 border-white/80 text-[#0F172A]'
    : 'bg-white/10 hover:bg-white/20 border-white/18 text-slate-100';
  const surfaceBox = isLight
    ? 'bg-white/38 border-white/65'
    : 'bg-white/[0.07] border-white/12';

  const handleAddTodo = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = draftText.trim();
    if (!trimmed) return;
    const nextItem: TodoItem = {
      id: `todo-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      text: trimmed,
      done: false,
      createdAt: Date.now(),
    };
    onUpdateTodos([nextItem, ...todos]);
    setDraftText('');
  };

  const handleToggleTodo = (id: string) => {
    const nextTodos = todos.map((item) =>
      item.id === id ? { ...item, done: !item.done } : item,
    );
    onUpdateTodos(nextTodos);
  };

  const handlePinTodo = (id: string) => {
    const nextActiveId = pomodoro.activeTaskId === id ? null : id;
    onUpdatePomodoro({
      ...pomodoro,
      activeTaskId: nextActiveId,
    });
  };

  const handleDeleteTodo = (id: string) => {
    onUpdateTodos(todos.filter((item) => item.id !== id));
    if (pomodoro.activeTaskId === id) {
      onUpdatePomodoro({ ...pomodoro, activeTaskId: null });
    }
  };

  return (
    <div className="w-full h-full px-4 py-2.5 flex flex-col gap-1.5 overflow-hidden select-none">
      {/* Phase Pills + Daily Streak Badge */}
      <div className="flex items-center justify-between gap-1.5 flex-shrink-0" data-no-drag="true">
        <div className="flex items-center gap-1 min-w-0">
          {PHASES.map((p) => {
            const active = pomodoro.phase === p.id;
            return (
              <button
                key={p.id}
                type="button"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={() =>
                  onUpdatePomodoro(switchPomodoroPhase(pomodoro, p.id, durations))
                }
                className={`px-2 py-0.5 rounded-full text-[10.5px] font-semibold border cursor-pointer transition-colors whitespace-nowrap ${
                  active
                    ? isLight
                      ? 'bg-[#0F172A] text-white border-[#0F172A]'
                      : 'bg-white text-[#0F172A] border-white'
                    : pillBtn
                }`}
              >
                {p.label}
              </button>
            );
          })}
        </div>

        <span
          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-semibold border flex-shrink-0 ${pillBtn}`}
          title="Số phiên tập trung hoàn thành hôm nay"
        >
          <Flame className="w-3 h-3 text-amber-500" />
          <span>{pomodoro.completedToday} phiên</span>
        </span>
      </div>

      {/* Pomodoro Liquid Wave Timer Row */}
      <div
        className={`rounded-2xl border px-3 py-1.5 flex items-center justify-between gap-2.5 flex-shrink-0 ${surfaceBox}`}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <LiquidWaveGauge
            remainingSec={pomodoro.remainingSec}
            totalSec={pomodoro.totalSec}
            phase={pomodoro.phase}
            running={pomodoro.running && !frozen && ecoMode !== 'ultraLight'}
            isLight={isLight}
          />
          <div className="min-w-0">
            <div className="text-[25px] font-bold tracking-tight leading-none tabular-nums">
              {formatTimeMmSs(pomodoro.remainingSec)}
            </div>
            <div className={`text-[10.5px] truncate mt-1 ${textSecondary}`}>
              {activeTask
                ? `Ghim: ${activeTask.text}`
                : pomodoro.phase === 'focus'
                  ? 'Sẵn sàng tập trung'
                  : 'Thư giãn mắt & hít thở'}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5 flex-shrink-0" data-no-drag="true">
          <motion.button
            type="button"
            whileTap={{ scale: 0.92 }}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => onUpdatePomodoro(togglePomodoroRunning(pomodoro))}
            aria-label={pomodoro.running ? 'Tạm dừng Pomodoro' : 'Bắt đầu Pomodoro'}
            title={pomodoro.running ? 'Tạm dừng' : 'Bắt đầu'}
            className="w-8 h-8 rounded-full flex items-center justify-center shadow-sm cursor-pointer"
            style={{
              backgroundColor: isLight ? '#0F172A' : '#F8FAFC',
              color: isLight ? '#F8FAFC' : '#0F172A',
            }}
          >
            {pomodoro.running ? (
              <Pause className="w-3.5 h-3.5 fill-current" />
            ) : (
              <Play className="w-3.5 h-3.5 fill-current ml-0.5" />
            )}
          </motion.button>

          <motion.button
            type="button"
            whileTap={{ scale: 0.92 }}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => onUpdatePomodoro(resetPomodoro(pomodoro, durations))}
            aria-label="Đặt lại Pomodoro"
            title="Đặt lại"
            className={`w-7 h-7 rounded-full border flex items-center justify-center cursor-pointer ${pillBtn}`}
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </motion.button>
        </div>
      </div>

      {/* Quick Study To-Do List */}
      <div className="flex-1 min-h-0 flex flex-col gap-1.5" data-no-drag="true">
        <form onSubmit={handleAddTodo} className="flex items-center gap-1.5 flex-shrink-0">
          <input
            type="text"
            value={draftText}
            onChange={(e) => setDraftText(e.target.value)}
            onFocus={() => {
              inputFocusedRef.current = true;
              onInputFocusChange?.(true);
            }}
            onBlur={() => {
              inputFocusedRef.current = false;
              onInputFocusChange?.(false);
            }}
            onPointerDown={(e) => {
              e.stopPropagation();
              inputFocusedRef.current = true;
              onInputFocusChange?.(true);
            }}
            placeholder="Thêm việc cần học..."
            className={`flex-1 min-w-0 h-7 px-2.5 rounded-xl border text-[11.5px] outline-none transition-colors ${
              isLight
                ? 'bg-white/55 border-white/80 text-[#0F172A] placeholder:text-[#0F172A]/45 focus:bg-white/80'
                : 'bg-white/10 border-white/18 text-slate-100 placeholder:text-slate-200/45 focus:bg-white/16'
            }`}
          />
          <motion.button
            type="submit"
            whileTap={{ scale: 0.92 }}
            onPointerDown={(e) => e.stopPropagation()}
            aria-label="Thêm nhiệm vụ"
            className={`w-7 h-7 rounded-xl border flex items-center justify-center cursor-pointer flex-shrink-0 ${pillBtn}`}
          >
            <Plus className="w-3.5 h-3.5" />
          </motion.button>
        </form>

        <div className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden pr-0.5 space-y-1 liquid-scroll">
          {todos.length === 0 ? (
            <div className={`text-[11px] text-center py-2.5 ${textMuted}`}>
              Chưa có mục tiêu nào · Nhập ở trên và nhấn Enter
            </div>
          ) : (
            todos.map((item) => {
              const isPinned = pomodoro.activeTaskId === item.id;
              return (
                <div
                  key={item.id}
                  className={`group flex items-center gap-1.5 px-2 py-1 rounded-xl border text-[11.5px] transition-colors ${
                    isPinned
                      ? isLight
                        ? 'bg-amber-500/14 border-amber-500/40'
                        : 'bg-amber-400/14 border-amber-400/35'
                      : surfaceBox
                  }`}
                >
                  <motion.button
                    type="button"
                    whileTap={{ scale: 0.84 }}
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={() => handleToggleTodo(item.id)}
                    aria-label={item.done ? 'Bỏ đánh dấu hoàn thành' : 'Đánh dấu hoàn thành'}
                    className={`w-4 h-4 rounded-md border flex items-center justify-center flex-shrink-0 cursor-pointer transition-colors ${
                      item.done
                        ? 'bg-emerald-500 border-emerald-500 text-white'
                        : isLight
                          ? 'border-slate-900/30 bg-white/60'
                          : 'border-white/35 bg-white/10'
                    }`}
                  >
                    {item.done && <Check className="w-2.5 h-2.5 stroke-[3]" />}
                  </motion.button>

                  <span
                    className={`flex-1 min-w-0 truncate ${
                      item.done ? `line-through ${textMuted}` : ''
                    }`}
                    title={item.text}
                  >
                    {item.text}
                  </span>

                  <button
                    type="button"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={() => handlePinTodo(item.id)}
                    aria-label={isPinned ? 'Bỏ ghim khỏi Dynamic Island' : 'Ghim lên Dynamic Island'}
                    title={isPinned ? 'Đang ghim trên Dynamic Island' : 'Ghim lên Dynamic Island'}
                    className={`w-5 h-5 rounded-md flex items-center justify-center cursor-pointer transition-opacity ${
                      isPinned
                        ? 'text-amber-500 opacity-100'
                        : `${textMuted} opacity-65 hover:opacity-100`
                    }`}
                  >
                    <Star className={`w-3 h-3 ${isPinned ? 'fill-current' : ''}`} />
                  </button>

                  <button
                    type="button"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={() => handleDeleteTodo(item.id)}
                    aria-label="Xóa nhiệm vụ"
                    title="Xóa"
                    className={`w-5 h-5 rounded-md flex items-center justify-center cursor-pointer transition-opacity opacity-55 hover:opacity-100 hover:text-rose-500 ${textMuted}`}
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
});
