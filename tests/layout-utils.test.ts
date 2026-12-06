import { describe, expect, it } from 'vitest';
import {
  WIDGET_DIMENSIONS,
  clampPosition,
  getDefaultLayout,
  getDisplayUiScale,
  getIslandUiScale,
  getScaledWidgetDimensions,
  getWidgetRect,
  rescaleLayout,
  resizeWidgetRect,
  resolveIslandVisibilityState,
  snapToGrid,
} from '../src/lib/layout-utils';
import type { WidgetId, WidgetPosition } from '../src/lib/types';

const WIDGET_IDS: WidgetId[] = ['spotify', 'telemetry', 'clockWeather', 'studyFocus', 'heroClock'];

function boxesOverlap(
  aPos: WidgetPosition,
  aSize: { width: number; height: number },
  bPos: WidgetPosition,
  bSize: { width: number; height: number },
): boolean {
  return (
    aPos.x < bPos.x + bSize.width &&
    aPos.x + aSize.width > bPos.x &&
    aPos.y < bPos.y + bSize.height &&
    aPos.y + aSize.height > bPos.y
  );
}

function expectValidNonOverlappingLayout(
  layout: Record<WidgetId, WidgetPosition>,
  width: number,
  height: number,
  padding = 16,
) {
  const scale = getDisplayUiScale(width, height);
  for (const id of WIDGET_IDS) {
    const pos = layout[id];
    const size = getScaledWidgetDimensions(id, scale);
    expect(pos.visible).toBe(true);
    expect(pos.x).toBeGreaterThanOrEqual(padding);
    expect(pos.y).toBeGreaterThanOrEqual(padding);
    expect(pos.x + size.width).toBeLessThanOrEqual(width - padding);
    expect(pos.y + size.height).toBeLessThanOrEqual(height - padding);
  }

  for (let i = 0; i < WIDGET_IDS.length; i += 1) {
    for (let j = i + 1; j < WIDGET_IDS.length; j += 1) {
      const idA = WIDGET_IDS[i];
      const idB = WIDGET_IDS[j];
      expect(
        boxesOverlap(
          layout[idA],
          getScaledWidgetDimensions(idA, scale),
          layout[idB],
          getScaledWidgetDimensions(idB, scale),
        ),
      ).toBe(false);
    }
  }
}

describe('layout-utils', () => {
  it('defines exact unified symmetric 348px wing dimensions and 500x192 heroClock', () => {
    expect(WIDGET_DIMENSIONS).toEqual({
      spotify: { width: 348, height: 224 },
      telemetry: { width: 348, height: 262 },
      clockWeather: { width: 348, height: 224 },
      studyFocus: { width: 348, height: 262 },
      heroClock: { width: 500, height: 192 },
    });
  });

  it('computes proportional display and island scales across 27-inch and 14-inch 150%-DPI screens', () => {
    expect(getDisplayUiScale(1920, 1080)).toBe(1);
    expect(getDisplayUiScale(1920, 1032)).toBe(1);
    expect(getDisplayUiScale(1280, 752)).toBe(0.77);
    expect(getDisplayUiScale(1280, 800)).toBe(0.77);

    expect(getIslandUiScale(1920, 1032)).toBe(1);
    expect(getIslandUiScale(1280, 752)).toBe(0.85);
    expect(getIslandUiScale(1280, 800)).toBe(0.85);
  });

  it.each([
    { label: '1920x1080', width: 1920, height: 1080 },
    { label: '1920x1032', width: 1920, height: 1032 },
    { label: '1280x800', width: 1280, height: 800 },
    { label: '1280x752', width: 1280, height: 752 },
  ] as const)(
    'enforces strict 0px mirror symmetry, centered HeroClock, equal wing-to-hero gaps, and safe Dock margin at $label',
    ({ width, height }) => {
      const scale = getDisplayUiScale(width, height);
      const spotifyW = getScaledWidgetDimensions('spotify', scale).width;
      const clockW = getScaledWidgetDimensions('clockWeather', scale).width;
      const telemetryW = getScaledWidgetDimensions('telemetry', scale).width;
      const studyW = getScaledWidgetDimensions('studyFocus', scale).width;
      const telemetryH = getScaledWidgetDimensions('telemetry', scale).height;
      const studyH = getScaledWidgetDimensions('studyFocus', scale).height;
      const heroW = getScaledWidgetDimensions('heroClock', scale).width;

      // All 4 wing cards must scale to the exact same width
      expect(spotifyW).toBe(clockW);
      expect(telemetryW).toBe(studyW);
      expect(spotifyW).toBe(telemetryW);

      for (const preset of ['showcase', 'bento', 'corners', 'study'] as const) {
        const layout = getDefaultLayout(width, height, preset);
        expectValidNonOverlappingLayout(layout, width, height);

        if (preset === 'showcase' || preset === 'bento' || preset === 'corners') {
          const leftMarginTop = layout.spotify.x;
          const rightMarginTop = width - (layout.clockWeather.x + clockW);
          const leftMarginBottom = layout.telemetry.x;
          const rightMarginBottom = width - (layout.studyFocus.x + studyW);

          // Exact 0px difference between left and right screen margins
          expect(leftMarginTop).toBe(rightMarginTop);
          expect(leftMarginBottom).toBe(rightMarginBottom);

          // HeroClock horizontally centered within <= 1px (odd-pixel rounding)
          expect(Math.abs((width - heroW) / 2 - layout.heroClock.x)).toBeLessThanOrEqual(1);

          // Left gap to HeroClock === Right gap from HeroClock within <= 1px
          const leftGapToHero = layout.heroClock.x - (layout.spotify.x + spotifyW);
          const rightGapFromHero = layout.clockWeather.x - (layout.heroClock.x + heroW);
          expect(Math.abs(leftGapToHero - rightGapFromHero)).toBeLessThanOrEqual(1);
        }

        if (preset === 'showcase') {
          const bottomSafe = height <= 840 ? Math.round(88 * scale) : Math.round(96 * scale);
          if (height <= 840) {
            expect(layout.heroClock.y).toBe(52);
          } else {
            expect(layout.heroClock.y).toBeGreaterThanOrEqual(64);
            expect(layout.heroClock.y).toBeLessThanOrEqual(76);
          }
          expect(layout.telemetry.y + telemetryH).toBeLessThanOrEqual(height - bottomSafe);
          expect(layout.studyFocus.y + studyH).toBeLessThanOrEqual(height - bottomSafe);
        }
      }
    },
  );

  it('maintains generous side margins and center breathing room on 1920x1080 and 1280x800', () => {
    const desktopBento = getDefaultLayout(1920, 1080, 'bento');
    expect(desktopBento.spotify.x).toBeGreaterThanOrEqual(96);
    expect(desktopBento.telemetry.x).toBeGreaterThanOrEqual(96);

    const desktopStudy = getDefaultLayout(1920, 1080, 'study');
    expect(desktopStudy.spotify.x).toBeGreaterThanOrEqual(96);

    const laptopScale = getDisplayUiScale(1280, 800);
    const laptopBento = getDefaultLayout(1280, 800, 'bento');
    const spotifyW = getScaledWidgetDimensions('spotify', laptopScale).width;
    const centerGap = laptopBento.clockWeather.x - (laptopBento.spotify.x + spotifyW);
    expect(centerGap).toBeGreaterThanOrEqual(560);
  });

  it('clamps widget positions inside work area with configurable padding', () => {
    const workArea = { width: 1920, height: 1080 };
    const size = { width: 348, height: 224 };

    expect(clampPosition({ x: -40, y: -10, visible: true }, size, workArea, 16)).toEqual({
      x: 16,
      y: 16,
      visible: true,
    });

    expect(clampPosition({ x: 1800, y: 1000, visible: false }, size, workArea, 16)).toEqual({
      x: 1920 - 348 - 16,
      y: 1080 - 224 - 16,
      visible: false,
    });

    expect(clampPosition({ x: 300.4, y: 400.6, visible: true }, size, workArea, 16)).toEqual({
      x: 300,
      y: 401,
      visible: true,
    });

    expect(clampPosition({ x: -5, y: -5 }, size, workArea, -10)).toEqual({
      x: 0,
      y: 0,
    });
  });

  it('snaps coordinates to nearest grid step and avoids -0', () => {
    expect(snapToGrid({ x: 25, y: 39, visible: true })).toEqual({
      x: 32,
      y: 32,
      visible: true,
    });

    const zeroSnap = snapToGrid({ x: -3, y: -7 }, 16);
    expect(Object.is(zeroSnap.x, -0)).toBe(false);
    expect(Object.is(zeroSnap.y, -0)).toBe(false);
    expect(zeroSnap).toEqual({ x: 0, y: 0 });

    expect(snapToGrid({ x: 50, y: 80 }, 32)).toEqual({ x: 64, y: 96 });
    expect(snapToGrid({ x: 23, y: 41 }, 0)).toEqual({ x: 23, y: 41 });
    expect(snapToGrid({ x: 23, y: 41 }, Number.NaN)).toEqual({ x: 23, y: 41 });
  });

  it('proportionally rescales layouts across display sizes and clamps inside bounds', () => {
    const base = getDefaultLayout(1920, 1080, 'bento');
    base.studyFocus.visible = false;

    const downscaled = rescaleLayout(base, { width: 1920, height: 1080 }, { width: 1280, height: 800 });
    expect(downscaled.studyFocus.visible).toBe(false);

    const compactScale = getDisplayUiScale(1280, 800);
    for (const id of WIDGET_IDS) {
      const pos = downscaled[id];
      const size = getScaledWidgetDimensions(id, compactScale);
      expect(pos.x).toBeGreaterThanOrEqual(16);
      expect(pos.y).toBeGreaterThanOrEqual(16);
      expect(pos.x + size.width).toBeLessThanOrEqual(1280 - 16);
      expect(pos.y + size.height).toBeLessThanOrEqual(800 - 16);
    }

    const fallback = rescaleLayout(base, { width: 0, height: 1080 }, { width: 1440, height: 900 });
    expect(fallback).toEqual(getDefaultLayout(1440, 900));
  });

  it('resizes each axis freely, keeping the opposite corner fixed and respecting the work area', () => {
    const workArea = { width: 800, height: 600 };
    const minimum = { width: 260, height: 168 };
    const origin = { x: 97, y: 79, width: 348, height: 224 };

    expect(resizeWidgetRect(origin, 'top-left', { x: -35, y: 21 }, minimum, workArea)).toEqual({
      x: 62,
      y: 100,
      width: 383,
      height: 203,
    });
    expect(resizeWidgetRect(origin, 'top-right', { x: 700, y: -900 }, minimum, workArea)).toEqual({
      x: 97,
      y: 16,
      width: 687,
      height: 287,
    });
    expect(resizeWidgetRect(origin, 'bottom-left', { x: 700, y: 900 }, minimum, workArea)).toEqual({
      x: 185,
      y: 79,
      width: 260,
      height: 505,
    });
    expect(
      resizeWidgetRect(origin, 'bottom-right', { x: -700, y: -900 }, minimum, workArea),
    ).toEqual({
      x: 97,
      y: 79,
      width: 260,
      height: 168,
    });
  });

  it('fits saved dimensions to smaller displays and falls back for invalid or legacy values', () => {
    const workArea = { width: 800, height: 600 };
    const saved = { x: 523, y: 430, width: 1000, height: -1, visible: true };
    expect(getWidgetRect('spotify', saved, 0.75, workArea)).toEqual({
      x: 16,
      y: 416,
      width: 768,
      height: 168,
    });
    expect(getWidgetRect('spotify', { x: 23, y: 43, visible: true }, 0.75, workArea)).toEqual({
      x: 23,
      y: 43,
      width: 261,
      height: 168,
    });
  });

  it('resolves Dynamic Island visibility cleanly across smart, edge, always, and hidden modes', () => {
    // Smart auto-hide (default): visible on Desktop, tucked when obstructed, visible when peeked or expanded
    expect(resolveIslandVisibilityState(undefined, false, false, false)).toBe('visible');
    expect(resolveIslandVisibilityState('smart', false, false, false)).toBe('visible');
    expect(resolveIslandVisibilityState('smart', true, false, false)).toBe('tucked');
    expect(resolveIslandVisibilityState('smart', true, true, false)).toBe('visible');
    expect(resolveIslandVisibilityState('smart', true, false, true)).toBe('visible');

    // Edge peek: always tucked unless peeked or expanded
    expect(resolveIslandVisibilityState('edge', false, false, false)).toBe('tucked');
    expect(resolveIslandVisibilityState('edge', true, false, false)).toBe('tucked');
    expect(resolveIslandVisibilityState('edge', false, true, false)).toBe('visible');
    expect(resolveIslandVisibilityState('edge', false, false, true)).toBe('visible');

    // Always visible
    expect(resolveIslandVisibilityState('always', true, false, false)).toBe('visible');
    expect(resolveIslandVisibilityState('always', false, false, false)).toBe('visible');

    // Hidden: invisible unless explicitly expanded (e.g. from System Tray Control Center)
    expect(resolveIslandVisibilityState('hidden', false, false, false)).toBe('hidden');
    expect(resolveIslandVisibilityState('hidden', false, true, false)).toBe('hidden');
    expect(resolveIslandVisibilityState('hidden', true, false, true)).toBe('visible');
  });
});
