import React, { useEffect, useMemo, useState } from 'react';
import { motion } from 'framer-motion';
import { AppWindow, PanelBottomOpen, RefreshCw } from 'lucide-react';
import type {
  ResolvedTheme,
  TrayIconActionKind,
  TrayIconItem,
} from '../../lib/types';

export interface TrayOverflowPopoverProps {
  items: TrayIconItem[];
  theme: ResolvedTheme;
  onAction: (
    id: string,
    action: TrayIconActionKind,
    screenPos?: { x: number; y: number },
  ) => void;
  onRefresh?: () => void;
  onOpenWindowsTray?: () => void;
  onClose: () => void;
}

type OverflowFilter = 'all' | 'hidden';

/**
 * Liquid Glass system tray overflow flyout anchored above the dock `^` button.
 * Renders captured Win32 tray icons cleanly without raising Windows' own taskbar.
 */
export const TrayOverflowPopover = React.memo(function TrayOverflowPopover({
  items,
  theme,
  onAction,
  onRefresh,
  onOpenWindowsTray,
  onClose,
}: TrayOverflowPopoverProps) {
  const isLight = theme === 'light';
  const [filter, setFilter] = useState<OverflowFilter>('all');
  const [hoveredItemId, setHoveredItemId] = useState<string | null>(null);
  const [fallbackMenuItem, setFallbackMenuItem] = useState<TrayIconItem | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);

  const hiddenCount = useMemo(
    () => items.filter((item) => !item.isPromoted).length,
    [items],
  );

  const visibleItems = useMemo(() => {
    const sorted = [...items].sort((a, b) => a.order - b.order);
    if (filter === 'hidden') {
      return sorted.filter((item) => !item.isPromoted);
    }
    return sorted;
  }, [items, filter]);

  const activeItem = useMemo(() => {
    if (fallbackMenuItem) return fallbackMenuItem;
    if (hoveredItemId) {
      return visibleItems.find((item) => item.id === hoveredItemId) ?? null;
    }
    return null;
  }, [fallbackMenuItem, hoveredItemId, visibleItems]);

  useEffect(() => {
    if (!isRefreshing) return;
    const timer = window.setTimeout(() => setIsRefreshing(false), 550);
    return () => window.clearTimeout(timer);
  }, [isRefreshing]);

  useEffect(() => {
    if (
      fallbackMenuItem &&
      !visibleItems.some((item) => item.id === fallbackMenuItem.id)
    ) {
      setFallbackMenuItem(null);
    }
  }, [fallbackMenuItem, visibleItems]);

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

  const mutedTextClass = isLight ? 'text-slate-600' : 'text-slate-300/75';
  const wellClass = isLight
    ? 'bg-slate-900/[0.045] border-slate-900/[0.08]'
    : 'bg-white/[0.05] border-white/[0.10]';
  const tileClass = isLight
    ? 'bg-white/70 hover:bg-white/95 border-slate-900/[0.08] text-slate-800 shadow-[0_1px_2px_rgba(15,23,42,0.06)]'
    : 'bg-white/[0.08] hover:bg-white/[0.16] border-white/[0.11] text-slate-100';
  const chipBtnClass = (active: boolean) =>
    active
      ? isLight
        ? 'bg-blue-600/14 text-blue-800 border-blue-600/22'
        : 'bg-blue-400/22 text-blue-100 border-blue-400/30'
      : isLight
        ? 'bg-transparent hover:bg-slate-900/[0.06] text-slate-600 border-transparent'
        : 'bg-transparent hover:bg-white/[0.09] text-slate-300 border-transparent';
  const headerIconBtnClass = isLight
    ? 'bg-white/65 hover:bg-white/95 border-slate-900/[0.09] text-slate-700'
    : 'bg-white/[0.08] hover:bg-white/[0.17] border-white/[0.12] text-slate-200';

  const getButtonScreenCenter = (el: HTMLElement): { x: number; y: number } => {
    const rect = el.getBoundingClientRect();
    const scale = window.devicePixelRatio || 1;
    const screenOriginX = (window.screenX ?? window.screenLeft ?? 0) * scale;
    const screenOriginY = (window.screenY ?? window.screenTop ?? 0) * scale;
    return {
      x: Math.round(screenOriginX + (rect.left + rect.width / 2) * scale),
      y: Math.round(screenOriginY + (rect.top + rect.height / 2) * scale),
    };
  };

  const toPhysicalScreenPos = (
    e: React.MouseEvent<HTMLElement>,
  ): { x: number; y: number } => {
    if (e.screenX === 0 && e.screenY === 0) {
      return getButtonScreenCenter(e.currentTarget);
    }
    const scale = window.devicePixelRatio || 1;
    return {
      x: Math.round(e.screenX * scale),
      y: Math.round(e.screenY * scale),
    };
  };

  const dispatchAction = (
    item: TrayIconItem,
    action: TrayIconActionKind,
    screenPos?: { x: number; y: number },
  ) => {
    onAction(item.id, action, screenPos);
    onClose();
  };

  const handleRightClick = (
    item: TrayIconItem,
    e: React.MouseEvent<HTMLButtonElement>,
  ) => {
    e.preventDefault();
    e.stopPropagation();
    const pos = toPhysicalScreenPos(e);
    if (item.isNative) {
      dispatchAction(item, 'rightClick', pos);
      return;
    }
    setFallbackMenuItem((prev) => (prev?.id === item.id ? null : item));
  };

  return (
    <motion.div
      data-dock-tray-overflow-popover="true"
      role="dialog"
      aria-label="Ứng dụng chạy nền"
      initial={{ opacity: 0, y: 10, scale: 0.96 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: 8, scale: 0.96 }}
      transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      className="liquid-dock-popover liquid-dock-overflow-panel pointer-events-auto relative rounded-[18px] p-2.5 flex flex-col gap-2 select-none"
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

      {/* Header bar */}
      <div className="relative z-10 flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="text-[12px] font-semibold tracking-[-0.01em] truncate">
            Ứng dụng nền
          </span>
          <span
            className={`text-[10px] font-semibold tabular-nums px-1.5 py-[1px] rounded-full ${
              isLight ? 'bg-slate-900/8 text-slate-600' : 'bg-white/12 text-slate-300'
            }`}
          >
            {visibleItems.length}
          </span>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <div className={`flex items-center p-0.5 rounded-[9px] border ${wellClass}`}>
            <button
              type="button"
              onClick={() => setFilter('all')}
              className={`h-[20px] px-1.5 rounded-[7px] border text-[10px] font-medium transition-colors cursor-pointer ${chipBtnClass(
                filter === 'all',
              )}`}
            >
              Tất cả
            </button>
            <button
              type="button"
              onClick={() => setFilter('hidden')}
              className={`h-[20px] px-1.5 rounded-[7px] border text-[10px] font-medium transition-colors cursor-pointer ${chipBtnClass(
                filter === 'hidden',
              )}`}
            >
              Đang ẩn{hiddenCount > 0 ? ` (${hiddenCount})` : ''}
            </button>
          </div>

          {onRefresh && (
            <button
              type="button"
              aria-label="Làm mới biểu tượng nền"
              title="Làm mới danh sách biểu tượng"
              onClick={() => {
                setIsRefreshing(true);
                onRefresh();
              }}
              className={`w-[24px] h-[24px] rounded-[8px] border flex items-center justify-center transition-colors cursor-pointer ${headerIconBtnClass}`}
            >
              <RefreshCw className={`w-3 h-3 ${isRefreshing ? 'animate-spin' : ''}`} />
            </button>
          )}

          {onOpenWindowsTray && (
            <button
              type="button"
              aria-label="Mở khay Windows gốc"
              title="Mở khay hệ thống Windows gốc"
              onClick={() => {
                onClose();
                onOpenWindowsTray();
              }}
              className={`w-[24px] h-[24px] rounded-[8px] border flex items-center justify-center transition-colors cursor-pointer ${headerIconBtnClass}`}
            >
              <PanelBottomOpen className="w-3 h-3" />
            </button>
          )}
        </div>
      </div>

      {/* Inline fallback action bar when right-clicking a registry/process-only icon */}
      {fallbackMenuItem && (
        <div
          className={`relative z-10 shrink-0 flex items-center justify-between gap-2 rounded-[11px] border px-2 py-1.5 text-[11px] ${wellClass}`}
        >
          <span className="truncate font-medium">
            {fallbackMenuItem.title || fallbackMenuItem.processName}
          </span>
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => dispatchAction(fallbackMenuItem, 'leftClick')}
              className={`h-[22px] px-2 rounded-[7px] border text-[10.5px] font-medium cursor-pointer ${headerIconBtnClass}`}
            >
              Mở
            </button>
            <button
              type="button"
              onClick={() => dispatchAction(fallbackMenuItem, 'doubleClick')}
              className={`h-[22px] px-2 rounded-[7px] border text-[10.5px] font-medium cursor-pointer ${headerIconBtnClass}`}
            >
              Mở nhanh
            </button>
          </div>
        </div>
      )}

      {/* Icon grid */}
      <div className="relative z-10 min-h-0 flex-1 overflow-y-auto pr-0.5 liquid-scroll">
        {visibleItems.length === 0 ? (
          <div
            className={`rounded-[12px] border px-3 py-4 text-center text-[11px] ${wellClass} ${mutedTextClass}`}
          >
            {filter === 'hidden'
              ? 'Không có biểu tượng đang ẩn nào.'
              : 'Chưa phát hiện ứng dụng nền nào.'}
          </div>
        ) : (
          <div className="grid grid-cols-5 gap-1.5">
            {visibleItems.map((item) => {
              const displayLabel = item.title || item.processName || 'Ứng dụng nền';
              const fullTooltip =
                item.tooltip && item.tooltip !== displayLabel
                  ? `${displayLabel}\n${item.tooltip}`
                  : displayLabel;

              return (
                <button
                  key={item.id}
                  type="button"
                  aria-label={displayLabel}
                  title={fullTooltip}
                  onMouseEnter={() => setHoveredItemId(item.id)}
                  onMouseLeave={() =>
                    setHoveredItemId((curr) => (curr === item.id ? null : curr))
                  }
                  onFocus={() => setHoveredItemId(item.id)}
                  onBlur={() =>
                    setHoveredItemId((curr) => (curr === item.id ? null : curr))
                  }
                  onClick={(e) => {
                    e.stopPropagation();
                    const pos = toPhysicalScreenPos(e);
                    dispatchAction(item, 'leftClick', pos);
                  }}
                  onDoubleClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    const pos = toPhysicalScreenPos(e);
                    dispatchAction(item, 'doubleClick', pos);
                  }}
                  onContextMenu={(e) => handleRightClick(item, e)}
                  onMouseUp={(e) => {
                    if (e.button === 1) {
                      e.preventDefault();
                      e.stopPropagation();
                      const pos = toPhysicalScreenPos(e);
                      dispatchAction(item, 'middleClick', pos);
                    }
                  }}
                  onAuxClick={(e) => {
                    if (e.button === 1) {
                      e.preventDefault();
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
                      e.preventDefault();
                      e.stopPropagation();
                      const pos = getButtonScreenCenter(e.currentTarget);
                      if (item.isNative) {
                        dispatchAction(item, 'rightClick', pos);
                      } else {
                        setFallbackMenuItem(item);
                      }
                    }
                  }}
                  className={`relative h-[42px] rounded-[12px] border flex items-center justify-center transition-all duration-150 cursor-pointer active:scale-[0.94] focus-visible:outline-2 focus-visible:outline-sky-500 ${tileClass}`}
                >
                  {item.iconDataUrl ? (
                    <img
                      src={item.iconDataUrl}
                      alt=""
                      aria-hidden="true"
                      draggable={false}
                      className="w-[20px] h-[20px] object-contain pointer-events-none"
                    />
                  ) : (
                    <AppWindow
                      aria-hidden="true"
                      className={`w-[18px] h-[18px] ${mutedTextClass}`}
                    />
                  )}
                  {item.isNative && (
                    <span
                      aria-hidden="true"
                      className={`absolute bottom-[3px] w-[4px] h-[4px] rounded-full ${
                        isLight ? 'bg-emerald-600/75' : 'bg-emerald-400/80'
                      }`}
                    />
                  )}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Tooltip & interaction hint footer */}
      <div
        className={`relative z-10 shrink-0 min-h-[30px] rounded-[11px] border px-2.5 py-1 flex flex-col justify-center ${wellClass}`}
      >
        {activeItem ? (
          <>
            <span className="text-[11px] font-semibold leading-tight truncate">
              {activeItem.title || activeItem.processName}
            </span>
            {activeItem.tooltip && activeItem.tooltip !== activeItem.title && (
              <span className={`text-[10px] leading-tight truncate ${mutedTextClass}`}>
                {activeItem.tooltip}
              </span>
            )}
          </>
        ) : (
          <span className={`text-[10px] leading-tight truncate ${mutedTextClass}`}>
            Chuột trái: mở • Đúp: kích hoạt • Chuột phải: menu gốc
          </span>
        )}
      </div>
    </motion.div>
  );
});
