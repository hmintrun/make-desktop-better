import React from 'react';
import { motion } from 'framer-motion';
import { Plus, X } from 'lucide-react';
import type { DockIconStyle, DockRunningWindow, ResolvedTheme } from '../../lib/types';
import { SquircleAppIcon } from './SquircleAppIcon';

export interface WindowSwitcherPopoverProps {
  appName: string;
  processName?: string;
  targetPath: string;
  iconKey?: string;
  iconDataUrl?: string | null;
  iconStyle: DockIconStyle;
  theme: ResolvedTheme;
  isActive: boolean;
  windows: DockRunningWindow[];
  onFocusWindow: (hwnd: string) => void;
  onCloseWindow: (hwnd: string) => void;
  onLaunchNew: () => void;
  onClosePopover: () => void;
  onPointerEnter?: () => void;
  onPointerLeave?: () => void;
}

/**
 * Floating Liquid Glass Multi-Window Switcher Popover (308px wide, max 248px tall)
 * anchored above multi-window Dock icons inside the 340px dockWindow.
 */
export const WindowSwitcherPopover = React.memo(function WindowSwitcherPopover({
  appName,
  processName,
  targetPath,
  iconKey,
  iconDataUrl,
  iconStyle,
  theme,
  isActive,
  windows,
  onFocusWindow,
  onCloseWindow,
  onLaunchNew,
  onClosePopover,
  onPointerEnter,
  onPointerLeave,
}: WindowSwitcherPopoverProps) {
  const isLight = theme === 'light';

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

  return (
    <motion.div
      data-dock-window-switcher="true"
      role="dialog"
      aria-label={`Danh sách cửa sổ ${appName}`}
      initial={{ opacity: 0, y: 7, scale: 0.96 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: 5, scale: 0.96 }}
      transition={{ duration: 0.15, ease: [0.22, 1, 0.36, 1] }}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
      className="liquid-dock-popover pointer-events-auto relative w-[308px] max-h-[248px] rounded-[20px] p-2.5 flex flex-col gap-2 select-none overflow-hidden"
      style={cardSurfaceStyle}
    >
      {/* Top Fresnel specular rim */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 h-[14px] rounded-t-[inherit]"
        style={{
          background: isLight
            ? 'linear-gradient(180deg, rgba(255,255,255,0.72) 0%, rgba(255,255,255,0) 100%)'
            : 'linear-gradient(180deg, rgba(255,255,255,0.18) 0%, rgba(255,255,255,0) 100%)',
        }}
      />

      {/* Header: App Icon + App Name + Count Badge + "+ Cửa sổ mới" */}
      <div className="relative z-10 flex items-center justify-between gap-2 px-0.5 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <SquircleAppIcon
            name={appName}
            processName={processName}
            targetPath={targetPath}
            iconKey={iconKey}
            iconDataUrl={iconDataUrl}
            iconStyle={iconStyle}
            theme={theme}
            size={22}
            active={isActive}
          />
          <span className="text-[12px] font-semibold tracking-tight truncate">{appName}</span>
          <span
            className={`min-w-[18px] h-[17px] px-1.5 rounded-full text-[10px] font-bold tabular-nums inline-flex items-center justify-center shrink-0 ${
              isLight
                ? 'bg-sky-500/15 text-sky-700 border border-sky-500/25'
                : 'bg-sky-400/20 text-sky-200 border border-sky-400/30'
            }`}
          >
            {windows.length}
          </span>
        </div>

        <button
          type="button"
          onClick={() => {
            onLaunchNew();
            onClosePopover();
          }}
          className={`inline-flex items-center gap-1 h-[24px] px-2 rounded-full border text-[10.5px] font-semibold transition-all duration-150 cursor-pointer active:scale-95 shrink-0 ${
            isLight
              ? 'bg-white/75 hover:bg-white text-sky-700 border-slate-900/10 shadow-[0_1px_4px_rgba(15,23,42,0.06)]'
              : 'bg-white/10 hover:bg-white/18 text-sky-300 border-white/15'
          }`}
        >
          <Plus className="w-3 h-3 shrink-0" />
          <span>Cửa sổ mới</span>
        </button>
      </div>

      {/* Scrollable Multi-Window List */}
      <div className="relative z-10 flex-1 min-h-0 overflow-y-auto liquid-scroll flex flex-col gap-1 pr-0.5">
        {windows.map((win, idx) => {
          const titleText = win.title?.trim() || `${appName} — Cửa sổ ${idx + 1}`;
          const rowClass = win.isActive
            ? isLight
              ? 'bg-sky-500/14 hover:bg-sky-500/20 border-sky-500/32'
              : 'bg-sky-400/18 hover:bg-sky-400/24 border-sky-400/35'
            : isLight
              ? 'bg-white/58 hover:bg-white/88 border-slate-900/[0.07]'
              : 'bg-white/[0.06] hover:bg-white/[0.13] border-white/[0.10]';

          return (
            <div
              key={win.hwnd}
              className={`group/row flex items-center gap-1.5 pl-2 pr-1.5 py-1.5 rounded-[12px] border transition-all duration-150 ${rowClass}`}
            >
              <button
                type="button"
                title={titleText}
                onClick={() => {
                  onFocusWindow(win.hwnd);
                  onClosePopover();
                }}
                className="flex-1 min-w-0 flex items-center gap-2 text-left cursor-pointer outline-none focus-visible:ring-1 focus-visible:ring-sky-400/70 rounded-md"
              >
                {/* Status dot / index */}
                <span className="w-3.5 flex items-center justify-center shrink-0">
                  {win.isActive ? (
                    <span
                      aria-label="Đang hiển thị"
                      className="w-2 h-2 rounded-full"
                      style={{
                        backgroundColor: isLight ? '#0284C7' : '#38BDF8',
                        boxShadow: isLight
                          ? '0 0 7px rgba(2, 132, 199, 0.65)'
                          : '0 0 9px rgba(56, 189, 248, 0.9)',
                      }}
                    />
                  ) : win.isMinimized ? (
                    <span
                      aria-hidden="true"
                      className={`w-1.5 h-1.5 rounded-full ${
                        isLight ? 'bg-amber-500/75' : 'bg-amber-400/80'
                      }`}
                    />
                  ) : (
                    <span
                      className={`text-[10px] font-semibold tabular-nums ${
                        isLight ? 'text-slate-500' : 'text-slate-400'
                      }`}
                    >
                      {idx + 1}
                    </span>
                  )}
                </span>

                {/* Readable window title */}
                <span className="flex-1 text-[11.5px] font-medium leading-snug truncate">
                  {titleText}
                </span>

                {/* Minimized badge */}
                {win.isMinimized && (
                  <span
                    className={`px-1.5 py-[1px] rounded-full text-[9.5px] font-semibold leading-tight shrink-0 ${
                      isLight
                        ? 'bg-amber-500/14 text-amber-700 border border-amber-500/25'
                        : 'bg-amber-400/16 text-amber-300 border border-amber-400/25'
                    }`}
                  >
                    Thu nhỏ
                  </span>
                )}
              </button>

              {/* Single-window close button */}
              <button
                type="button"
                title="Đóng cửa sổ này"
                aria-label={`Đóng ${titleText}`}
                onClick={(e) => {
                  e.stopPropagation();
                  onCloseWindow(win.hwnd);
                }}
                className={`w-5 h-5 rounded-full flex items-center justify-center shrink-0 transition-all duration-150 cursor-pointer opacity-55 group-hover/row:opacity-100 ${
                  isLight
                    ? 'hover:bg-rose-500/15 hover:text-rose-600 text-slate-600'
                    : 'hover:bg-rose-500/22 hover:text-rose-300 text-slate-300'
                }`}
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          );
        })}
      </div>
    </motion.div>
  );
});

export default WindowSwitcherPopover;
