import React, { useCallback, useEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import {
  Bluetooth,
  Cable,
  ExternalLink,
  Sun,
  Volume1,
  Volume2,
  VolumeX,
  Wifi,
  WifiOff,
} from 'lucide-react';
import type {
  ResolvedTheme,
  SystemControlAction,
  SystemStatusState,
} from '../../lib/types';

export interface SystemTrayPopoverProps {
  systemStatus: SystemStatusState;
  volume: number;
  muted: boolean;
  theme: ResolvedTheme;
  previewMode?: boolean;
  onSetVolume: (level?: number, mute?: boolean) => void;
  onSystemControl: (action: SystemControlAction, value?: number) => void;
  onClose: () => void;
}

function clamp01(val: number): number {
  return Math.min(1, Math.max(0, val));
}

function calcSliderFraction(el: HTMLDivElement | null, clientX: number): number {
  if (!el) return 0;
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0) return 0;
  return clamp01((clientX - rect.left) / rect.width);
}

/**
 * Apple Control Center / Windows 11 Quick Settings hybrid Liquid Glass card
 * anchored above the right side of the Dock (292px wide, ~244px tall — zero clipping in 340px dockWindow).
 */
export const SystemTrayPopover = React.memo(function SystemTrayPopover({
  systemStatus,
  volume,
  muted,
  theme,
  previewMode = false,
  onSetVolume,
  onSystemControl,
  onClose,
}: SystemTrayPopoverProps) {
  const isLight = theme === 'light';
  const showBrightness = systemStatus.brightnessSupported || previewMode;

  const volTrackRef = useRef<HTMLDivElement | null>(null);
  const brightTrackRef = useRef<HTMLDivElement | null>(null);
  const brightThrottleRef = useRef<number>(0);

  const [dragVolume, setDragVolume] = useState<number | null>(null);
  const [dragBrightness, setDragBrightness] = useState<number | null>(null);

  useEffect(() => {
    setDragBrightness(null);
  }, [systemStatus.brightness]);

  const effectiveVol = dragVolume !== null ? dragVolume : clamp01(volume);
  const volumePct = muted ? 0 : Math.round(effectiveVol * 100);

  const effectiveBrightness = Math.round(
    Math.min(100, Math.max(10, dragBrightness ?? systemStatus.brightness ?? 80)),
  );
  const brightnessProgressPct = ((effectiveBrightness - 10) / 90) * 100;

  const pushBrightness = useCallback(
    (pct: number, immediate = false) => {
      const clamped = Math.round(Math.min(100, Math.max(10, pct)));
      const now = Date.now();
      if (immediate || now - brightThrottleRef.current >= 55) {
        brightThrottleRef.current = now;
        onSystemControl('setBrightness', clamped);
      }
    },
    [onSystemControl],
  );

  const wifiActive = systemStatus.wifiEnabled && systemStatus.wifiConnected;
  const ethernetOnly = systemStatus.ethernetConnected && !wifiActive;
  const networkConnected = wifiActive || systemStatus.ethernetConnected;
  const wifiStatusLabel = wifiActive ? systemStatus.wifiSsid || 'Đã kết nối' : ethernetOnly ? 'Mạng dây' : 'Chưa kết nối';
  const wifiBadge = wifiActive
    ? `${Math.round(Math.min(100, Math.max(0, systemStatus.wifiSignal)))}%`
    : systemStatus.ethernetConnected
      ? 'LAN'
      : systemStatus.wifiEnabled
        ? 'Bật'
        : 'Tắt';

  const btActive = systemStatus.bluetoothEnabled;
  const btStatusLabel =
    systemStatus.bluetoothConnectedCount > 0
      ? systemStatus.bluetoothDeviceName || `${systemStatus.bluetoothConnectedCount} thiết bị`
      : systemStatus.bluetoothEnabled
        ? 'Đang bật'
        : 'Đang tắt';

  const cardSurfaceStyle: React.CSSProperties = isLight
    ? {
        background:
          'linear-gradient(155deg, rgba(255, 255, 255, 0.94) 0%, rgba(244, 247, 252, 0.90) 60%, rgba(235, 241, 250, 0.92) 100%)',
        border: '1px solid rgba(255, 255, 255, 0.90)',
        boxShadow:
          '0 14px 32px -8px rgba(15, 23, 42, 0.24), inset 0 1px 0 rgba(255, 255, 255, 0.96), inset 0 -1px 0 rgba(15, 23, 42, 0.07)',
        color: '#0F172A',
      }
    : {
        background:
          'linear-gradient(155deg, rgba(22, 27, 40, 0.95) 0%, rgba(13, 17, 26, 0.93) 65%, rgba(10, 13, 21, 0.95) 100%)',
        border: '1px solid rgba(255, 255, 255, 0.18)',
        boxShadow:
          '0 16px 36px -8px rgba(0, 0, 0, 0.62), inset 0 1px 0 rgba(255, 255, 255, 0.30), inset 0 -1px 0 rgba(255, 255, 255, 0.06)',
        color: '#F8FAFC',
      };

  const subCardClass = isLight
    ? 'bg-white/62 border-slate-900/[0.08]'
    : 'bg-white/[0.07] border-white/[0.12]';

  const mutedTextClass = isLight ? 'text-slate-600' : 'text-slate-300/75';
  const connectedTileClass = isLight
    ? 'bg-blue-600/9 hover:bg-blue-600/14 border-blue-600/19'
    : 'bg-blue-400/12 hover:bg-blue-400/20 border-blue-400/22';
  const connectedIconClass = isLight ? 'bg-blue-600/14 text-blue-800' : 'bg-blue-400/24 text-blue-100';
  const disconnectedIconClass = isLight ? 'bg-slate-900/10 text-slate-600' : 'bg-white/12 text-slate-300';

  const actionBtnClass = isLight
    ? 'bg-white/62 hover:bg-white/90 border-slate-900/[0.08] text-slate-800'
    : 'bg-white/[0.07] hover:bg-white/[0.15] border-white/[0.12] text-slate-100';

  return (
    <motion.div
      data-dock-tray-popover="true"
      role="dialog"
      aria-label="Điều khiển nhanh hệ thống"
      initial={{ opacity: 0, y: 8, scale: 0.96 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: 6, scale: 0.96 }}
      transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      className="liquid-dock-popover liquid-dock-tray-panel pointer-events-auto relative rounded-[18px] p-2.5 flex flex-col gap-2 select-none"
      style={cardSurfaceStyle}
    >
      {/* Top Fresnel specular rim */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 h-[16px] rounded-t-[inherit]"
        style={{
          background: isLight
            ? 'linear-gradient(180deg, rgba(255,255,255,0.72) 0%, rgba(255,255,255,0) 100%)'
            : 'linear-gradient(180deg, rgba(255,255,255,0.18) 0%, rgba(255,255,255,0) 100%)',
        }}
      />

      {/* 1. Top 2-Column Quick Connectivity Tiles */}
      <div className="relative z-10 grid grid-cols-2 gap-2">
        {/* Wi-Fi Tile */}
        <button
          type="button"
          onClick={() => {
            onSystemControl('openWifi');
            onClose();
          }}
          className={`flex items-center gap-2 h-[48px] px-2.5 rounded-[15px] border text-left transition-all duration-150 cursor-pointer active:scale-[0.98] ${
            networkConnected ? connectedTileClass : `${subCardClass} hover:opacity-95`
          }`}
        >
          <span
            className={`w-7 h-7 rounded-full flex items-center justify-center shrink-0 ${
              networkConnected ? connectedIconClass : disconnectedIconClass
            }`}
          >
            {ethernetOnly ? (
              <Cable className="w-3.5 h-3.5" />
            ) : systemStatus.wifiEnabled ? (
              <Wifi className="w-3.5 h-3.5" />
            ) : (
              <WifiOff className="w-3.5 h-3.5" />
            )}
          </span>
          <span className="min-w-0 flex-1">
            <span className="flex items-center justify-between gap-1">
              <span className="text-[11.5px] font-semibold leading-tight truncate">
                {ethernetOnly ? 'Ethernet' : 'Wi-Fi'}
              </span>
              <span
                className={`text-[10px] font-semibold tabular-nums px-1 py-[0.5px] rounded ${
                  networkConnected
                    ? isLight
                      ? 'bg-sky-500/16 text-sky-700'
                      : 'bg-sky-400/20 text-sky-200'
                    : isLight
                      ? 'bg-slate-900/8 text-slate-500'
                      : 'bg-white/10 text-slate-400'
                }`}
              >
                {wifiBadge}
              </span>
            </span>
            <span className={`block text-[10px] leading-tight truncate mt-0.5 ${mutedTextClass}`}>
              {wifiStatusLabel}
            </span>
          </span>
        </button>

        {/* Bluetooth Tile */}
        <button
          type="button"
          onClick={() => {
            onSystemControl('openBluetooth');
            onClose();
          }}
          className={`flex items-center gap-2 h-[48px] px-2.5 rounded-[15px] border text-left transition-all duration-150 cursor-pointer active:scale-[0.98] ${
            btActive ? connectedTileClass : `${subCardClass} hover:opacity-95`
          }`}
        >
          <span
            className={`w-7 h-7 rounded-full flex items-center justify-center shrink-0 ${
              btActive ? connectedIconClass : disconnectedIconClass
            }`}
          >
            <Bluetooth className="w-3.5 h-3.5" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-[11.5px] font-semibold leading-tight truncate">
              Bluetooth
            </span>
            <span className={`block text-[10px] leading-tight truncate mt-0.5 ${mutedTextClass}`}>
              {btStatusLabel}
            </span>
          </span>
        </button>
      </div>

      {/* 2. Sound / Volume Slider Card */}
      <div
        onWheel={(e) => {
          if (e.deltaY === 0) return;
          e.stopPropagation();
          const step = e.deltaY < 0 ? 0.05 : -0.05;
          const next = Math.round(clamp01((muted ? 0 : effectiveVol) + step) * 100) / 100;
          onSetVolume(next, next === 0);
        }}
        className={`relative z-10 px-2.5 py-1.5 rounded-[15px] border ${subCardClass}`}
      >
        <div className="flex items-center justify-between gap-1.5 mb-1">
          <span className="text-[10.5px] font-semibold truncate">
            {systemStatus.audioDeviceName || 'Âm thanh hệ thống'}
          </span>
          <div className="flex items-center gap-1 shrink-0">
            <span className={`text-[10.5px] font-semibold tabular-nums ${mutedTextClass}`}>
              {muted ? 'Tắt' : `${volumePct}%`}
            </span>
            <button
              type="button"
              title="Mở cài đặt Âm thanh"
              aria-label="Mở cài đặt Âm thanh"
              onClick={() => {
                onSystemControl('openSound');
                onClose();
              }}
              className={`w-5 h-5 rounded-md flex items-center justify-center transition-colors cursor-pointer ${
                isLight ? 'hover:bg-slate-900/10 text-slate-600' : 'hover:bg-white/14 text-slate-300'
              }`}
            >
              <ExternalLink className="w-3 h-3" />
            </button>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            aria-label={muted ? 'Bật tiếng' : 'Tắt tiếng'}
            onClick={() => onSetVolume(undefined, !muted)}
            className={`w-6 h-6 rounded-full flex items-center justify-center shrink-0 transition-colors cursor-pointer ${
              muted
                ? 'bg-rose-500/18 text-rose-400'
                : isLight
                  ? 'bg-slate-900/8 hover:bg-slate-900/14 text-slate-800'
                  : 'bg-white/10 hover:bg-white/18 text-white'
            }`}
          >
            {muted || volumePct === 0 ? (
              <VolumeX className="w-3.5 h-3.5" />
            ) : volumePct < 50 ? (
              <Volume1 className="w-3.5 h-3.5" />
            ) : (
              <Volume2 className="w-3.5 h-3.5" />
            )}
          </button>

          <div
            ref={volTrackRef}
            role="slider"
            tabIndex={0}
            aria-label="Âm lượng"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={volumePct}
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              const frac = Number(calcSliderFraction(volTrackRef.current, e.clientX).toFixed(2));
              setDragVolume(frac);
              onSetVolume(frac, frac === 0);
            }}
            onPointerMove={(e) => {
              if (dragVolume === null) return;
              const frac = Number(calcSliderFraction(volTrackRef.current, e.clientX).toFixed(2));
              setDragVolume(frac);
              onSetVolume(frac, frac === 0);
            }}
            onPointerUp={(e) => {
              if (dragVolume !== null) {
                const frac = Number(calcSliderFraction(volTrackRef.current, e.clientX).toFixed(2));
                setDragVolume(null);
                onSetVolume(frac, frac === 0);
              }
              if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                e.currentTarget.releasePointerCapture(e.pointerId);
              }
            }}
            onPointerCancel={(e) => {
              setDragVolume(null);
              if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                e.currentTarget.releasePointerCapture(e.pointerId);
              }
            }}
            onLostPointerCapture={() => {
              setDragVolume(null);
            }}
            onKeyDown={(e) => {
              const base = muted ? 0 : effectiveVol;
              if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
                e.preventDefault();
                const next = Math.round(clamp01(base + 0.05) * 100) / 100;
                onSetVolume(next, next === 0);
              } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
                e.preventDefault();
                const next = Math.round(clamp01(base - 0.05) * 100) / 100;
                onSetVolume(next, next === 0);
              }
            }}
            className="flex-1 h-5 flex items-center cursor-pointer touch-none focus-visible:outline-2 focus-visible:outline-sky-500 rounded-full"
          >
            <div
              className={`relative w-full h-1.5 rounded-full overflow-hidden ${
                isLight ? 'bg-slate-900/14' : 'bg-white/16'
              }`}
            >
              <div
                className="h-full rounded-full transition-[width] duration-75"
                style={{
                  width: `${volumePct}%`,
                  background: isLight
                    ? 'linear-gradient(90deg, #0284C7 0%, #0EA5E9 100%)'
                    : 'linear-gradient(90deg, #38BDF8 0%, #7DD3FC 100%)',
                }}
              />
            </div>
          </div>
        </div>
      </div>

      {/* 3. Screen Brightness Slider Card */}
      {showBrightness && (
        <div
          onWheel={(e) => {
            if (e.deltaY === 0) return;
            e.stopPropagation();
            const step = e.deltaY < 0 ? 5 : -5;
            const next = Math.min(100, Math.max(10, effectiveBrightness + step));
            setDragBrightness(next);
            pushBrightness(next, true);
          }}
          className={`relative z-10 px-2.5 py-1.5 rounded-[15px] border ${subCardClass}`}
        >
          <div className="flex items-center justify-between gap-1.5 mb-1">
            <span className="text-[10.5px] font-semibold">Độ sáng màn hình</span>
            <span className={`text-[10.5px] font-semibold tabular-nums ${mutedTextClass}`}>
              {effectiveBrightness}%
            </span>
          </div>

          <div className="flex items-center gap-2">
            <span
              className={`w-6 h-6 rounded-full flex items-center justify-center shrink-0 ${
                isLight ? 'bg-amber-500/15 text-amber-600' : 'bg-amber-400/18 text-amber-300'
              }`}
            >
              <Sun className="w-3.5 h-3.5" />
            </span>

            <div
              ref={brightTrackRef}
              role="slider"
              tabIndex={0}
              aria-label="Độ sáng màn hình"
              aria-valuemin={10}
              aria-valuemax={100}
              aria-valuenow={effectiveBrightness}
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId);
                const frac = calcSliderFraction(brightTrackRef.current, e.clientX);
                const pct = Math.round(10 + frac * 90);
                setDragBrightness(pct);
                pushBrightness(pct, true);
              }}
              onPointerMove={(e) => {
                if (!(e.buttons & 1)) return;
                const frac = calcSliderFraction(brightTrackRef.current, e.clientX);
                const pct = Math.round(10 + frac * 90);
                setDragBrightness(pct);
                pushBrightness(pct, false);
              }}
              onPointerUp={(e) => {
                const frac = calcSliderFraction(brightTrackRef.current, e.clientX);
                const pct = Math.round(10 + frac * 90);
                setDragBrightness(null);
                pushBrightness(pct, true);
                if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                  e.currentTarget.releasePointerCapture(e.pointerId);
                }
              }}
              onPointerCancel={(e) => {
                setDragBrightness(null);
                if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                  e.currentTarget.releasePointerCapture(e.pointerId);
                }
              }}
              onLostPointerCapture={() => {
                setDragBrightness(null);
              }}
              onKeyDown={(e) => {
                if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
                  e.preventDefault();
                  const next = Math.min(100, Math.max(10, effectiveBrightness + 5));
                  setDragBrightness(next);
                  pushBrightness(next, true);
                } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
                  e.preventDefault();
                  const next = Math.min(100, Math.max(10, effectiveBrightness - 5));
                  setDragBrightness(next);
                  pushBrightness(next, true);
                }
              }}
              className="flex-1 h-5 flex items-center cursor-pointer touch-none focus-visible:outline-2 focus-visible:outline-amber-500 rounded-full"
            >
              <div
                className={`relative w-full h-1.5 rounded-full overflow-hidden ${
                  isLight ? 'bg-slate-900/14' : 'bg-white/16'
                }`}
              >
                <div
                  className="h-full rounded-full transition-[width] duration-75"
                  style={{
                    width: `${Math.min(100, Math.max(0, brightnessProgressPct))}%`,
                    background: isLight
                      ? 'linear-gradient(90deg, #D97706 0%, #F59E0B 100%)'
                      : 'linear-gradient(90deg, #F59E0B 0%, #FCD34D 100%)',
                  }}
                />
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 4. Bottom Quick Action Row */}
      <div className="relative z-10 grid grid-cols-4 gap-1.5">
        <button
          type="button"
          title="Mở Cài đặt hệ thống Windows (Win+I)"
          aria-label="Cài đặt Windows"
          onClick={() => {
            onSystemControl('openSettings');
            onClose();
          }}
          className={`flex flex-col items-center justify-center h-[40px] px-1 rounded-[12px] border transition-all duration-150 cursor-pointer active:scale-95 ${actionBtnClass}`}
        >
          <span className="text-[10px] font-semibold leading-tight">Cài đặt</span>
          <span className={`text-[10px] font-medium leading-tight mt-0.5 ${mutedTextClass}`}>
            Win+I
          </span>
        </button>

        <button
          type="button"
          onClick={() => {
            onSystemControl('openQuickSettings');
            onClose();
          }}
          className={`flex flex-col items-center justify-center h-[40px] px-1 rounded-[12px] border transition-all duration-150 cursor-pointer active:scale-95 ${actionBtnClass}`}
        >
          <span className="text-[10px] font-semibold leading-tight">Cài đặt nhanh</span>
          <span className={`text-[10px] font-medium leading-tight mt-0.5 ${mutedTextClass}`}>
            Win+A
          </span>
        </button>

        <button
          type="button"
          onClick={() => {
            onSystemControl('openNotifications');
            onClose();
          }}
          className={`flex flex-col items-center justify-center h-[40px] px-1 rounded-[12px] border transition-all duration-150 cursor-pointer active:scale-95 ${actionBtnClass}`}
        >
          <span className="text-[10px] font-semibold leading-tight">Thông báo</span>
          <span className={`text-[10px] font-medium leading-tight mt-0.5 ${mutedTextClass}`}>
            Win+N
          </span>
        </button>

        <button
          type="button"
          title="Hiện tạm Taskbar Windows 8 giây để dùng Unikey / Zalo / khay hệ thống"
          onClick={() => {
            onSystemControl('peekTaskbar', 8000);
            onClose();
          }}
          className={`flex flex-col items-center justify-center h-[40px] px-1 rounded-[12px] border transition-all duration-150 cursor-pointer active:scale-95 ${actionBtnClass}`}
        >
          <span className="text-[10px] font-semibold leading-tight">Khay hệ thống</span>
          <span className={`text-[10px] font-medium leading-tight mt-0.5 ${mutedTextClass}`}>
            Hiện 8s
          </span>
        </button>
      </div>
    </motion.div>
  );
});

export default SystemTrayPopover;
