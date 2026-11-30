import React, { useEffect, useState } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import { AppWindow, Plus, X } from 'lucide-react';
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
  capturePreviews: boolean;
  onFocusWindow: (hwnd: string) => void;
  onCloseWindow: (hwnd: string) => void;
  onLaunchNew: () => void;
  onClosePopover: () => void;
}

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
  capturePreviews,
  onFocusWindow,
  onCloseWindow,
  onLaunchNew,
  onClosePopover,
}: WindowSwitcherPopoverProps) {
  const reduceMotion = useReducedMotion();
  const getPreviews = capturePreviews ? window.liquidAPI?.getDockWindowPreviews : undefined;
  const captureKey = getPreviews
    ? windows.slice(0, 32).map(({ hwnd, pid, isMinimized }) => `${hwnd}:${pid}:${isMinimized}`).join(',')
    : '';
  const [result, setResult] = useState<{ key: string; images: Record<string, string> }>();
  const hasVisibleWindows = windows.some((window) => !window.isMinimized);

  useEffect(() => {
    if (!captureKey || !getPreviews) return;
    let current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const hwnds = captureKey.split(',').map((key) => key.split(':', 1)[0]);
    const update = async () => {
      try {
        const images = await getPreviews(hwnds);
        if (current) setResult({ key: captureKey, images });
      } catch {
        // Keep the last successful preview while the backend is temporarily unavailable.
      } finally {
        if (current && hasVisibleWindows) timer = setTimeout(update, 1_000);
      }
    };
    void update();
    return () => {
      current = false;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [captureKey, getPreviews, hasVisibleWindows]);

  const images = captureKey && result?.key === captureKey ? result.images : undefined;

  return (
    <motion.div
      data-dock-window-switcher="true"
      data-theme={theme}
      data-single={windows.length === 1}
      role="dialog"
      aria-label={`Danh sách cửa sổ ${appName}`}
      initial={reduceMotion ? false : { opacity: 0, y: 5 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: 3 }}
      transition={{ duration: reduceMotion ? 0 : 0.14, ease: 'easeOut' }}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      className="liquid-dock-popover liquid-dock-preview-panel pointer-events-auto"
    >
      <header className="liquid-dock-preview-header">
        <SquircleAppIcon
          name={appName}
          processName={processName}
          targetPath={targetPath}
          iconKey={iconKey}
          iconDataUrl={iconDataUrl}
          iconStyle={iconStyle}
          theme={theme}
          size={21}
          active={isActive}
        />
        <span className="min-w-0 flex-1 truncate">{appName}</span>
        <button
          type="button"
          className="liquid-dock-preview-new"
          onClick={() => {
            onLaunchNew();
            onClosePopover();
          }}
        >
          <Plus size={13} aria-hidden="true" />
          <span>Cửa sổ mới</span>
        </button>
      </header>

      <div className="liquid-dock-preview-grid" role="group" aria-label="Xem trước cửa sổ">
        {windows.map((win, index) => {
          const title = win.title?.trim() || `${appName} · Cửa sổ ${index + 1}`;
          const image = images?.[win.hwnd];

          return (
            <div className="liquid-dock-preview-card" data-active={win.isActive} key={win.hwnd}>
              <button
                type="button"
                aria-current={win.isActive ? true : undefined}
                aria-label={title}
                title={title}
                className="liquid-dock-preview-select"
                onClick={() => {
                  onFocusWindow(win.hwnd);
                  onClosePopover();
                }}
              >
                <span className="liquid-dock-preview-image">
                  {image ? (
                    <>
                      <img src={image} alt="" draggable={false} />
                      {win.isMinimized && <span className="liquid-dock-preview-stale">Ảnh gần nhất</span>}
                    </>
                  ) : (
                    <>
                      <AppWindow size={24} strokeWidth={1.5} aria-hidden="true" />
                      <span>{win.isMinimized ? 'Thu nhỏ' : 'Chưa có ảnh xem trước'}</span>
                    </>
                  )}
                </span>
                <span className="liquid-dock-preview-title truncate">{title}</span>
              </button>
              <button
                type="button"
                aria-label={`Đóng ${title}`}
                title="Đóng cửa sổ"
                className="liquid-dock-preview-close"
                onClick={() => onCloseWindow(win.hwnd)}
              >
                <X size={13} aria-hidden="true" />
              </button>
            </div>
          );
        })}
      </div>
    </motion.div>
  );
});

export default WindowSwitcherPopover;
