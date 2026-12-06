import type { IslandMode, LayoutPreset, WidgetId, WidgetPosition } from './types';

export type IslandVisibilityState = 'hidden' | 'tucked' | 'visible';

/**
 * Resolves whether the Dynamic Island should be completely hidden, tucked into the slim top-edge
 * handle, or fully visible based on user mode, top-zone obstruction, edge-peek, and expanded state.
 */
export function resolveIslandVisibilityState(
  islandMode: IslandMode | undefined,
  obstructed: boolean,
  peeked: boolean,
  expanded: boolean,
): IslandVisibilityState {
  const mode: IslandMode = islandMode ?? 'smart';
  if (mode === 'hidden' && !expanded) {
    return 'hidden';
  }
  if (expanded) {
    return 'visible';
  }
  const wantsAutoHide = mode === 'edge' || (mode === 'smart' && obstructed);
  if (wantsAutoHide && !peeked) {
    return 'tucked';
  }
  return 'visible';
}

export interface Size {
  width: number;
  height: number;
}

export interface Point {
  x: number;
  y: number;
}

export type WidgetRect = Point & Size;
export type ResizeCorner = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';

export const WIDGET_PADDING = 16;

export const WIDGET_DIMENSIONS: Record<WidgetId, Size> = {
  spotify: { width: 348, height: 224 },
  telemetry: { width: 348, height: 262 },
  clockWeather: { width: 348, height: 224 },
  studyFocus: { width: 348, height: 262 },
  heroClock: { width: 500, height: 192 },
};

export const WIDGET_IDS: WidgetId[] = [
  'spotify',
  'telemetry',
  'clockWeather',
  'studyFocus',
  'heroClock',
];

/**
 * Computes proportional widget scale so compact displays (e.g. 14" 1280x800 / 1280x752) match the airy
 * visual density of large desktop monitors (e.g. 27" 1920x1080) while preserving crispness.
 */
export function getDisplayUiScale(width: number, height: number): number {
  const safeW = Math.max(800, Math.round(width));
  const safeH = Math.max(600, Math.round(height));
  const raw = Math.min(safeW / 1660, safeH / 940);
  if (raw >= 0.96) return 1;
  return Math.round(Math.max(0.74, Math.min(1, raw)) * 100) / 100;
}

/**
 * Computes proportional scale for the top-center Dynamic Island on compact displays.
 */
export function getIslandUiScale(width: number, height: number): number {
  const safeW = Math.max(800, Math.round(width));
  const safeH = Math.max(600, Math.round(height));
  const raw = Math.min(safeW / 1500, safeH / 880);
  if (raw >= 0.97) return 1;
  return Math.round(Math.max(0.84, Math.min(1, raw)) * 100) / 100;
}

/**
 * Returns the effective screen-space pixel dimensions of a widget at a given display scale.
 */
export function getScaledWidgetDimensions(id: WidgetId, scale: number): Size {
  const base = WIDGET_DIMENSIONS[id];
  const s = Number.isFinite(scale) && scale > 0 ? scale : 1;
  return {
    width: Math.round(base.width * s),
    height: Math.round(base.height * s),
  };
}

/**
 * Snaps a coordinate pair to the nearest grid multiple.
 */
export function snapToGrid<T extends Point>(pos: T, gridSize: number = 16): T {
  const step = Number.isFinite(gridSize) && gridSize > 1 ? gridSize : 1;
  const x = Math.round(pos.x / step) * step || 0;
  const y = Math.round(pos.y / step) * step || 0;
  return { ...pos, x, y };
}

/**
 * Clamps a widget's top-left coordinate so the entire widget remains inside the work area.
 */
export function clampPosition<T extends Point>(
  pos: T,
  widgetSize: Size,
  workArea: { width: number; height: number; x?: number; y?: number },
  padding: number = 16,
): T {
  const pad = Math.max(0, padding);
  const maxX = Math.max(pad, workArea.width - widgetSize.width - pad);
  const maxY = Math.max(pad, workArea.height - widgetSize.height - pad);
  const x = Math.min(maxX, Math.max(pad, Math.round(pos.x)));
  const y = Math.min(maxY, Math.max(pad, Math.round(pos.y)));
  return { ...pos, x, y };
}

export function getWidgetRect(
  id: WidgetId,
  position: WidgetPosition,
  scale: number,
  workArea: Size,
): WidgetRect {
  const defaults = getScaledWidgetDimensions(id, scale);
  const fit = (value: number | undefined, fallback: number, extent: number) => {
    const size = value !== undefined && Number.isFinite(value) && value > 0 ? value : fallback;
    return Math.min(Math.max(1, Math.round(size)), Math.max(1, extent - 2 * WIDGET_PADDING));
  };
  const size = {
    width: fit(position.width, defaults.width, workArea.width),
    height: fit(position.height, defaults.height, workArea.height),
  };
  return { ...clampPosition({ x: position.x, y: position.y }, size, workArea), ...size };
}

export function resizeWidgetRect(
  rect: WidgetRect,
  corner: ResizeCorner,
  delta: Point,
  minimum: Size,
  workArea: Size,
): WidgetRect {
  const fromLeft = corner.endsWith('left');
  const fromTop = corner.startsWith('top');
  const right = rect.x + rect.width;
  const bottom = rect.y + rect.height;
  const minWidth = Math.min(rect.width, minimum.width);
  const minHeight = Math.min(rect.height, minimum.height);
  const width = Math.min(
    Math.round(rect.width + (fromLeft ? -delta.x : delta.x)),
    fromLeft ? right - WIDGET_PADDING : workArea.width - rect.x - WIDGET_PADDING,
  );
  const height = Math.min(
    Math.round(rect.height + (fromTop ? -delta.y : delta.y)),
    fromTop ? bottom - WIDGET_PADDING : workArea.height - rect.y - WIDGET_PADDING,
  );
  const nextWidth = Math.max(minWidth, width);
  const nextHeight = Math.max(minHeight, height);
  return {
    x: fromLeft ? right - nextWidth : rect.x,
    y: fromTop ? bottom - nextHeight : rect.y,
    width: nextWidth,
    height: nextHeight,
  };
}

/**
 * Generates a balanced, symmetric non-overlapping default widget layout scaled cleanly for
 * both large desktop monitors (1920x1080) and compact 14" laptop displays (1280x800 / 1280x752).
 */
export function getDefaultLayout(
  width: number,
  height: number,
  preset: LayoutPreset = 'showcase',
): Record<WidgetId, WidgetPosition> {
  const safeW = Math.max(800, Math.round(width));
  const safeH = Math.max(600, Math.round(height));
  const scale = getDisplayUiScale(safeW, safeH);

  const spotifySize = getScaledWidgetDimensions('spotify', scale);
  const telemetrySize = getScaledWidgetDimensions('telemetry', scale);
  const clockSize = getScaledWidgetDimensions('clockWeather', scale);
  const studySize = getScaledWidgetDimensions('studyFocus', scale);
  const heroSize = getScaledWidgetDimensions('heroClock', scale);

  const sideMargin =
    safeW >= 1600 ? 80 : Math.max(32, snapToGrid({ x: Math.round(safeW * 0.05), y: 0 }, 16).x);
  let leftColX = safeW >= 1600 ? 112 : sideMargin;
  let rightColX = Math.round(safeW - clockSize.width - leftColX);

  if (rightColX < leftColX + spotifySize.width + 24) {
    leftColX = 16;
    rightColX = Math.max(
      leftColX + spotifySize.width + 24,
      Math.round(safeW - clockSize.width - leftColX),
    );
  }

  const gap = Math.max(14, Math.round(24 * scale));
  const topY = snapToGrid({ x: 0, y: Math.max(56, Math.round(safeH * 0.088)) }, 16).y;
  const row2Y = snapToGrid({ x: 0, y: topY + spotifySize.height + gap }, 16).y;
  const heroCenterX = Math.round((safeW - heroSize.width) / 2);
  const heroTopY = Math.round(64 + 8 * scale);

  let raw: Record<WidgetId, WidgetPosition>;

  if (preset === 'showcase') {
    const showcaseSideMargin =
      safeW >= 1600 ? 80 : Math.max(24, snapToGrid({ x: Math.round(safeW * 0.032), y: 0 }, 16).x);
    let wingLeftX = safeW >= 1600 ? 96 : showcaseSideMargin;
    let wingRightX = Math.round(safeW - clockSize.width - wingLeftX);

    // Guarantee generous horizontal separation between Hero Clock and both wing columns
    if (wingLeftX + spotifySize.width + 16 > heroCenterX) {
      wingLeftX = 16;
      wingRightX = Math.round(safeW - clockSize.width - wingLeftX);
    }

    const showcaseHeroTopY = safeH <= 840 ? 52 : heroTopY;
    const bottomSafe = safeH <= 840 ? Math.round(88 * scale) : Math.round(96 * scale);
    const wingGap = Math.max(14, Math.round(22 * scale));
    const leftStackH = spotifySize.height + wingGap + telemetrySize.height;
    const rightStackH = clockSize.height + wingGap + studySize.height;
    const maxStackH = Math.max(leftStackH, rightStackH);
    const maxWingTopY = Math.max(16, safeH - bottomSafe - maxStackH);
    const desiredWingTopY = snapToGrid({ x: 0, y: Math.max(88, Math.round(safeH * 0.16)) }, 16).y;
    let wingTopY = Math.min(desiredWingTopY, maxWingTopY);

    // If screen is unusually narrow and wings would still collide horizontally with Hero Clock,
    // push wing columns below Hero Clock.
    const horizontalCollision =
      wingLeftX + spotifySize.width + 8 > heroCenterX ||
      heroCenterX + heroSize.width + 8 > wingRightX;
    if (horizontalCollision) {
      const collisionMaxTopY = Math.max(16, safeH - 16 - maxStackH);
      wingTopY = Math.min(collisionMaxTopY, showcaseHeroTopY + heroSize.height + wingGap);
    }

    const effectiveBottomSafe = horizontalCollision ? 16 : bottomSafe;
    const wingRow2Y = Math.min(
      safeH - effectiveBottomSafe - Math.max(telemetrySize.height, studySize.height),
      snapToGrid({ x: 0, y: wingTopY + spotifySize.height + wingGap }, 16).y,
    );

    raw = {
      heroClock: { x: heroCenterX, y: showcaseHeroTopY, visible: true },
      spotify: { x: wingLeftX, y: wingTopY, visible: true },
      telemetry: { x: wingLeftX, y: wingRow2Y, visible: true },
      clockWeather: { x: wingRightX, y: wingTopY, visible: true },
      studyFocus: { x: wingRightX, y: wingRow2Y, visible: true },
    };
  } else if (preset === 'corners') {
    let cornerTopY = snapToGrid({ x: 0, y: Math.max(48, Math.round(safeH * 0.075)) }, 16).y;
    if (leftColX + telemetrySize.width + 8 > heroCenterX) {
      cornerTopY = heroTopY + heroSize.height + gap;
    }
    const bottomMargin = Math.max(24, Math.round(48 * scale));
    const spotifyBottomY = safeH - spotifySize.height - bottomMargin;
    const studyBottomY = safeH - studySize.height - bottomMargin;
    raw = {
      telemetry: { x: leftColX, y: cornerTopY, visible: true },
      spotify: { x: leftColX, y: spotifyBottomY, visible: true },
      clockWeather: { x: rightColX, y: cornerTopY, visible: true },
      studyFocus: { x: rightColX, y: studyBottomY, visible: true },
      heroClock: { x: heroCenterX, y: heroTopY, visible: true },
    };
  } else if (preset === 'study') {
    const midRightX = Math.max(
      leftColX,
      snapToGrid({ x: rightColX - spotifySize.width - gap, y: 0 }, 16).x,
    );
    const studyHeroX = Math.max(16, Math.round((midRightX - heroSize.width) / 2));
    raw = {
      spotify: { x: midRightX, y: topY, visible: true },
      telemetry: { x: midRightX, y: row2Y, visible: true },
      clockWeather: { x: rightColX, y: topY, visible: true },
      studyFocus: { x: rightColX, y: row2Y, visible: true },
      heroClock: { x: studyHeroX, y: heroTopY, visible: true },
    };
  } else {
    const bentoTopY =
      leftColX + spotifySize.width + 8 > heroCenterX
        ? heroTopY + heroSize.height + gap
        : topY;
    const bentoRow2Y =
      bentoTopY === topY
        ? row2Y
        : snapToGrid({ x: 0, y: bentoTopY + spotifySize.height + gap }, 16).y;
    raw = {
      spotify: { x: leftColX, y: bentoTopY, visible: true },
      telemetry: { x: leftColX, y: bentoRow2Y, visible: true },
      clockWeather: { x: rightColX, y: bentoTopY, visible: true },
      studyFocus: { x: rightColX, y: bentoRow2Y, visible: true },
      heroClock: { x: heroCenterX, y: heroTopY, visible: true },
    };
  }

  const bounds = { width: safeW, height: safeH };
  const result = {} as Record<WidgetId, WidgetPosition>;
  for (const id of WIDGET_IDS) {
    const clamped = clampPosition(raw[id], getScaledWidgetDimensions(id, scale), bounds, 16);
    result[id] = { x: clamped.x, y: clamped.y, visible: raw[id].visible };
  }
  return result;
}

/**
 * Proportionally rescales an existing widget layout to a new monitor dimension and clamps inside bounds.
 */
export function rescaleLayout(
  layout: Record<WidgetId, WidgetPosition>,
  fromSize: Size,
  toSize: Size,
): Record<WidgetId, WidgetPosition> {
  if (fromSize.width <= 0 || fromSize.height <= 0) {
    return getDefaultLayout(toSize.width, toSize.height);
  }
  const scaleX = toSize.width / fromSize.width;
  const scaleY = toSize.height / fromSize.height;
  const toScale = getDisplayUiScale(toSize.width, toSize.height);
  const fallback = getDefaultLayout(toSize.width, toSize.height);
  const result = {} as Record<WidgetId, WidgetPosition>;

  for (const id of WIDGET_IDS) {
    const current = layout[id];
    if (!current) {
      result[id] = fallback[id];
      continue;
    }
    const scaled = {
      ...current,
      x: Math.round(current.x * scaleX),
      y: Math.round(current.y * scaleY),
    };
    const { x, y } = getWidgetRect(id, scaled, toScale, toSize);
    result[id] = { ...scaled, x, y };
  }
  return result;
}
