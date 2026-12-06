import React, { useEffect, useId, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Activity,
  ArrowDown,
  ArrowUp,
  Battery,
  BatteryCharging,
  ChevronLeft,
  Cpu,
  Wifi,
} from 'lucide-react';
import type { ProcessInfo, ResolvedTheme, TelemetryState } from '../../lib/types';
import { formatBytesPerSec } from '../../lib/formatters';

export interface TelemetryWidgetProps {
  telemetry: TelemetryState | null;
  history: TelemetryState[];
  processes: ProcessInfo[];
  theme: ResolvedTheme;
  frozen?: boolean;
  onRequestProcesses: () => void;
}

type MetricKey = 'cpu' | 'ram' | 'gpu';

/** Condenses verbose Intel/AMD CPU brand strings into a crisp hardware badge. */
export function shortenCpuName(cpuName?: string | null): string {
  if (!cpuName) return 'Giám sát hệ thống';
  let s = cpuName
    .replace(/\(R\)|\(TM\)|®|™/gi, '')
    .replace(/\b(1[0-9]th|2[0-9]th|[0-9]+th)\s+Gen\b/gi, '')
    .replace(/\bIntel\s+Core\b/gi, 'Core')
    .replace(/\bIntel\b/gi, '')
    .replace(/\bAMD\b/gi, '')
    .replace(/\bw\/\s*.*$/i, '')
    .replace(/\bwith\s+.*$/i, '')
    .replace(/@\s*[\d.]+\s*GHz/i, '')
    .replace(/\b(CPU|Processor)\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (s.startsWith('Core Ultra')) {
    s = s.replace(/^Core\s+/, '');
  }
  return s.length > 22 ? `${s.slice(0, 21).trim()}…` : s || 'Giám sát hệ thống';
}

interface MetricSpec {
  key: MetricKey;
  label: string;
  percent: number;
  sublabel: string;
  startColor: string;
  endColor: string;
  glowColor: string;
}

interface LiquidRingGaugeProps {
  spec: MetricSpec;
  selected: boolean;
  theme: ResolvedTheme;
  onSelect: () => void;
}

function LiquidRingGauge({ spec, selected, theme, onSelect }: LiquidRingGaugeProps) {
  const gradId = useId();
  const isLight = theme === 'light';
  const pct = Math.min(100, Math.max(0, spec.percent));

  const size = 66;
  const r = 25;
  const stroke = 6;
  const circ = 2 * Math.PI * r;
  const dashOffset = circ * (1 - pct / 100);

  return (
    <motion.button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onSelect();
      }}
      onPointerDown={(e) => e.stopPropagation()}
      whileHover={{ scale: 1.03 }}
      whileTap={{ scale: 0.96 }}
      transition={{ type: 'spring', stiffness: 420, damping: 28 }}
      className={`flex flex-col items-center justify-center py-1.5 px-1 rounded-2xl border cursor-pointer transition-all select-none ${
        selected
          ? isLight
            ? 'bg-white/62 border-white/90 shadow-sm'
            : 'bg-white/16 border-white/35 shadow-sm'
          : isLight
            ? 'bg-white/25 hover:bg-white/42 border-white/45'
            : 'bg-white/5 hover:bg-white/10 border-white/10'
      }`}
    >
      <div className="relative flex items-center justify-center" style={{ width: size, height: size }}>
        {/* Inner liquid ambient tint */}
        <div
          className="absolute inset-2 rounded-full pointer-events-none transition-opacity"
          style={{
            background: `radial-gradient(circle, ${spec.glowColor} 0%, transparent 74%)`,
            opacity: selected ? 0.28 : 0.14,
          }}
        />
        <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="-rotate-90">
          <defs>
            <linearGradient id={gradId} x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor={spec.startColor} />
              <stop offset="100%" stopColor={spec.endColor} />
            </linearGradient>
          </defs>
          <circle
            cx={size / 2}
            cy={size / 2}
            r={r}
            fill="none"
            stroke={isLight ? 'rgba(15, 23, 42, 0.12)' : 'rgba(255, 255, 255, 0.14)'}
            strokeWidth={stroke}
          />
          <motion.circle
            cx={size / 2}
            cy={size / 2}
            r={r}
            fill="none"
            stroke={`url(#${gradId})`}
            strokeWidth={stroke}
            strokeLinecap="round"
            strokeDasharray={circ}
            animate={{ strokeDashoffset: dashOffset }}
            transition={{ type: 'spring', stiffness: 120, damping: 20 }}
          />
        </svg>

        <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
          <span
            className={`text-[13px] font-bold tabular-nums leading-none ${
              isLight ? 'text-[#0F172A]' : 'text-white'
            }`}
          >
            {Math.round(pct)}%
          </span>
          <span
            className={`text-[10px] font-semibold tracking-wider uppercase mt-0.5 ${
              isLight ? 'text-[#0F172A]/60' : 'text-slate-200/65'
            }`}
          >
            {spec.label}
          </span>
        </div>
      </div>

      <span
        className={`mt-1 text-[10px] font-medium tabular-nums truncate max-w-[94px] ${
          isLight ? 'text-[#0F172A]/75' : 'text-slate-200/80'
        }`}
      >
        {spec.sublabel}
      </span>
    </motion.button>
  );
}

/** Build smooth quadratic midpoint SVG path and closed area path from normalized 0..100 values. */
function buildSmoothSparkPaths(
  values: number[],
  width: number,
  height: number,
  padY = 5
): { line: string; area: string; lastX: number; lastY: number } {
  const pts = values.length >= 2 ? values : [values[0] ?? 0, values[0] ?? 0];
  const innerH = Math.max(4, height - padY * 2);
  const coords = pts.map((v, i) => {
    const clamped = Math.min(100, Math.max(0, v));
    const x = (i / (pts.length - 1)) * width;
    const y = padY + (1 - clamped / 100) * innerH;
    return { x, y };
  });

  let line = `M ${coords[0].x.toFixed(1)} ${coords[0].y.toFixed(1)}`;
  const last = coords[coords.length - 1];
  if (coords.length === 2) {
    line += ` L ${last.x.toFixed(1)} ${last.y.toFixed(1)}`;
  } else {
    for (let i = 1; i < coords.length - 1; i++) {
      const midX = (coords[i].x + coords[i + 1].x) / 2;
      const midY = (coords[i].y + coords[i + 1].y) / 2;
      line += ` Q ${coords[i].x.toFixed(1)} ${coords[i].y.toFixed(1)}, ${midX.toFixed(1)} ${midY.toFixed(1)}`;
    }
    const prev = coords[coords.length - 2];
    line += ` Q ${prev.x.toFixed(1)} ${prev.y.toFixed(1)}, ${last.x.toFixed(1)} ${last.y.toFixed(1)}`;
  }

  const area = `${line} L ${last.x.toFixed(1)} ${height} L ${coords[0].x.toFixed(1)} ${height} Z`;
  return { line, area, lastX: last.x, lastY: last.y };
}

/** System telemetry Liquid Glass desktop widget (~360x262px). */
export const TelemetryWidget = React.memo(function TelemetryWidget({
  telemetry,
  history,
  processes,
  theme,
  frozen = false,
  onRequestProcesses,
}: TelemetryWidgetProps) {
  const [selectedMetric, setSelectedMetric] = useState<MetricKey>('cpu');
  const [showProcesses, setShowProcesses] = useState(false);
  const sparkGradId = useId();

  const isLight = theme === 'light';
  const textPrimary = isLight ? 'text-[#0F172A]' : 'text-slate-50';
  const textSecondary = isLight ? 'text-[#0F172A]/72' : 'text-slate-200/75';
  const textMuted = isLight ? 'text-[#0F172A]/52' : 'text-slate-300/55';
  const pillSurface = isLight
    ? 'bg-white/48 hover:bg-white/70 border-white/75 text-[#0F172A]'
    : 'bg-white/10 hover:bg-white/18 border-white/18 text-white';

  // Fetch processes immediately on open & refresh every 3s while open (paused when frozen)
  useEffect(() => {
    if (!showProcesses || frozen) return;
    onRequestProcesses();
    const id = window.setInterval(onRequestProcesses, 3000);
    return () => window.clearInterval(id);
  }, [showProcesses, frozen, onRequestProcesses]);

  const cpuPct = telemetry?.cpuPercent ?? 0;
  const ramPct = telemetry?.ramPercent ?? 0;
  const gpuPct = telemetry?.gpuPercent ?? 0;

  const specs: MetricSpec[] = useMemo(
    () => [
      {
        key: 'cpu',
        label: 'CPU',
        percent: cpuPct,
        sublabel: telemetry ? `${telemetry.cpuClockGhz.toFixed(1)} GHz` : '— GHz',
        startColor: '#0ea5e9',
        endColor: '#6366f1',
        glowColor: 'rgba(14, 165, 233, 0.7)',
      },
      {
        key: 'ram',
        label: 'RAM',
        percent: ramPct,
        sublabel: telemetry
          ? `${telemetry.ramUsedGb.toFixed(1)}/${telemetry.ramTotalGb.toFixed(1)}G`
          : '—/—G',
        startColor: '#a855f7',
        endColor: '#ec4899',
        glowColor: 'rgba(168, 85, 247, 0.7)',
      },
      {
        key: 'gpu',
        label: 'GPU',
        percent: gpuPct,
        sublabel: telemetry ? `VRAM ${telemetry.gpuMemUsedGb.toFixed(1)}G` : 'VRAM —',
        startColor: '#10b981',
        endColor: '#14b8a6',
        glowColor: 'rgba(16, 185, 129, 0.7)',
      },
    ],
    [cpuPct, ramPct, gpuPct, telemetry]
  );

  const activeSpec = specs.find((s) => s.key === selectedMetric) ?? specs[0];

  const sparkValues = useMemo(() => {
    const slice = history.slice(-60);
    const list = slice.length > 0 ? slice : telemetry ? [telemetry] : [];
    if (list.length === 0) return [0, 0];
    return list.map((item) => {
      if (selectedMetric === 'ram') return item.ramPercent;
      if (selectedMetric === 'gpu') return item.gpuPercent;
      return item.cpuPercent;
    });
  }, [history, telemetry, selectedMetric]);

  const sparkMin = Math.round(Math.min(...sparkValues));
  const sparkMax = Math.round(Math.max(...sparkValues));
  const sparkPaths = useMemo(() => buildSmoothSparkPaths(sparkValues, 316, 40, 4), [sparkValues]);

  const batteryPct =
    telemetry && telemetry.batteryPercent < 0
      ? 100
      : Math.min(100, Math.max(0, telemetry?.batteryPercent ?? 100));
  const isCharging = Boolean(telemetry?.batteryCharging || telemetry?.batteryAcOnline);

  return (
    <div className="w-full h-full px-4 py-3 flex flex-col justify-between select-none box-border overflow-hidden">
      {/* Header */}
      <div className="flex items-center justify-between gap-2 h-[26px]">
        <div
          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-[11px] font-semibold min-w-0 ${
            isLight
              ? 'bg-white/50 border-white/75 text-[#0F172A]'
              : 'bg-white/10 border-white/18 text-slate-100'
          }`}
        >
          <Cpu className="w-3.5 h-3.5 flex-shrink-0 opacity-80" />
          <span className="truncate">{shortenCpuName(telemetry?.cpuName)}</span>
        </div>

        <motion.button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setShowProcesses((v) => !v);
          }}
          onPointerDown={(e) => e.stopPropagation()}
          whileHover={{ scale: 1.04 }}
          whileTap={{ scale: 0.94 }}
          transition={{ type: 'spring', stiffness: 420, damping: 26 }}
          className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full border text-[11px] font-semibold cursor-pointer transition-colors flex-shrink-0 ${pillSurface}`}
        >
          {showProcesses ? (
            <>
              <ChevronLeft className="w-3.5 h-3.5" />
              <span>Tổng quan</span>
            </>
          ) : (
            <>
              <Activity className="w-3 h-3" />
              <span>Tiến trình</span>
            </>
          )}
        </motion.button>
      </div>

      {/* Main switchable body: Gauges + Sparkline OR Top 5 Processes */}
      <div className="flex-1 min-h-0 my-1.5 relative overflow-hidden">
        <AnimatePresence mode="wait" initial={false}>
          {!showProcesses ? (
            <motion.div
              key="gauges"
              initial={{ opacity: 0, x: -12 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -12 }}
              transition={{ duration: 0.2, ease: 'easeOut' }}
              className="h-full flex flex-col justify-between gap-1.5"
            >
              {/* 3 Liquid Ring Gauges */}
              <div className="grid grid-cols-3 gap-2">
                {specs.map((spec) => (
                  <LiquidRingGauge
                    key={spec.key}
                    spec={spec}
                    selected={selectedMetric === spec.key}
                    theme={theme}
                    onSelect={() => setSelectedMetric(spec.key)}
                  />
                ))}
              </div>

              {/* 60s Sparkline Area Chart */}
              <div
                className={`rounded-2xl border px-2.5 pt-1.5 pb-1 flex flex-col justify-between ${
                  isLight
                    ? 'bg-white/38 border-white/68'
                    : 'bg-white/6 border-white/14'
                }`}
              >
                <div className="flex items-center justify-between text-[10px]">
                  <span className={`font-semibold tracking-tight ${textSecondary}`}>
                    {activeSpec.label} · 60 giây
                  </span>
                  <span
                    className={`px-1.5 py-0.5 rounded-full text-[10px] font-semibold tabular-nums ${
                      isLight
                        ? 'bg-white/60 text-[#0F172A]/80'
                        : 'bg-white/10 text-slate-200/85'
                    }`}
                  >
                    Thấp {sparkMin}% · Đỉnh {sparkMax}%
                  </span>
                </div>

                <svg
                  viewBox="0 0 316 40"
                  preserveAspectRatio="none"
                  className="w-full h-[36px] overflow-visible mt-0.5"
                >
                  <defs>
                    <linearGradient id={sparkGradId} x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor={activeSpec.startColor} stopOpacity="0.42" />
                      <stop offset="100%" stopColor={activeSpec.endColor} stopOpacity="0.02" />
                    </linearGradient>
                  </defs>
                  {/* Reference line at 50% */}
                  <line
                    x1="0"
                    y1="20"
                    x2="316"
                    y2="20"
                    stroke={isLight ? 'rgba(15,23,42,0.08)' : 'rgba(255,255,255,0.09)'}
                    strokeDasharray="3 3"
                    strokeWidth="1"
                  />
                  <path d={sparkPaths.area} fill={`url(#${sparkGradId})`} />
                  <path
                    d={sparkPaths.line}
                    fill="none"
                    stroke={activeSpec.startColor}
                    strokeWidth="2"
                    strokeLinecap="round"
                  />
                  <circle
                    cx={sparkPaths.lastX}
                    cy={sparkPaths.lastY}
                    r="3"
                    fill={activeSpec.endColor}
                    stroke={isLight ? '#ffffff' : '#0f172a'}
                    strokeWidth="1.5"
                  />
                </svg>
              </div>
            </motion.div>
          ) : (
            <motion.div
              key="processes"
              initial={{ opacity: 0, x: 14 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: 14 }}
              transition={{ duration: 0.2, ease: 'easeOut' }}
              className={`h-full rounded-2xl border px-2.5 py-2 flex flex-col justify-between ${
                isLight ? 'bg-white/40 border-white/70' : 'bg-white/7 border-white/15'
              }`}
            >
              <div className="flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider px-1">
                <span className={textMuted}>Top 5 Tiến trình</span>
                <span className={textMuted}>CPU · RAM</span>
              </div>

              <div className="flex-1 flex flex-col justify-center gap-1 mt-1">
                {processes.length === 0 ? (
                  <div className={`text-center text-[11.5px] py-6 ${textSecondary}`}>
                    Đang tải danh sách tiến trình…
                  </div>
                ) : (
                  processes.slice(0, 5).map((proc, idx) => {
                    const barPct = Math.min(100, Math.max(4, proc.cpuPercent * 2));
                    return (
                      <div
                        key={`${proc.pid}-${idx}`}
                        className={`relative flex items-center justify-between gap-2 px-2 py-1 rounded-xl overflow-hidden ${
                          isLight ? 'bg-white/45' : 'bg-white/8'
                        }`}
                      >
                        <div
                          className="absolute inset-y-0 left-0 pointer-events-none opacity-20"
                          style={{
                            width: `${barPct}%`,
                            background: 'linear-gradient(90deg, #0ea5e9, #6366f1)',
                          }}
                        />
                        <div className="relative flex items-center gap-1.5 min-w-0">
                          <span className={`text-[10px] font-bold tabular-nums w-3 ${textMuted}`}>
                            {idx + 1}
                          </span>
                          <span className={`text-[11.5px] font-semibold truncate ${textPrimary}`}>
                            {proc.name}
                          </span>
                        </div>

                        <div className="relative flex items-center gap-2.5 flex-shrink-0 text-[11px] tabular-nums">
                          <span className={`font-semibold ${textPrimary}`}>
                            {proc.cpuPercent.toFixed(1)}%
                          </span>
                          <span className={`font-medium w-[54px] text-right ${textSecondary}`}>
                            {Math.round(proc.ramMb)} MB
                          </span>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* Footer Pill Strip: Battery + Wi-Fi */}
      <div className="flex items-center justify-between gap-2 h-[26px]">
        {/* Battery pill */}
        <div
          className={`flex items-center gap-1.5 px-2.5 py-1 rounded-full border flex-shrink-0 ${
            isLight
              ? 'bg-white/48 border-white/75 text-[#0F172A]'
              : 'bg-white/10 border-white/18 text-slate-100'
          }`}
        >
          {isCharging ? (
            <BatteryCharging
              className={`w-3.5 h-3.5 ${isLight ? 'text-emerald-700' : 'text-emerald-400'}`}
            />
          ) : (
            <Battery className="w-3.5 h-3.5 opacity-80" />
          )}

          <div
            className={`w-9 h-1.5 rounded-full overflow-hidden ${
              isLight ? 'bg-slate-900/15' : 'bg-white/18'
            }`}
          >
            <motion.div
              className="h-full rounded-full"
              animate={{ width: `${batteryPct}%` }}
              transition={{ duration: 0.4 }}
              style={{
                background:
                  batteryPct <= 20 && !isCharging
                    ? '#ef4444'
                    : isCharging
                      ? '#22c55e'
                      : isLight
                        ? '#0F172A'
                        : '#f8fafc',
              }}
            />
          </div>

          <span className="text-[10.5px] font-semibold tabular-nums">
            {Math.round(batteryPct)}%
          </span>
        </div>

        {/* Network pill */}
        <div
          className={`flex-1 min-w-0 flex items-center justify-between gap-1.5 px-2.5 py-1 rounded-full border text-[10.5px] font-medium tabular-nums ${
            isLight
              ? 'bg-white/48 border-white/75 text-[#0F172A]'
              : 'bg-white/10 border-white/18 text-slate-100'
          }`}
          title={telemetry?.netName || 'Wi-Fi'}
        >
          <Wifi className="w-3.5 h-3.5 flex-shrink-0 opacity-80" />
          <span className="inline-flex items-center gap-0.5 truncate">
            <ArrowDown className={`w-3 h-3 ${isLight ? 'text-sky-700' : 'text-sky-300'}`} />
            {formatBytesPerSec(telemetry?.netRxBps ?? 0)}
          </span>
          <span className="inline-flex items-center gap-0.5 truncate">
            <ArrowUp className={`w-3 h-3 ${isLight ? 'text-indigo-700' : 'text-indigo-300'}`} />
            {formatBytesPerSec(telemetry?.netTxBps ?? 0)}
          </span>
        </div>
      </div>
    </div>
  );
});
