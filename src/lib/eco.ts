import type { DockConfig, EcoConfig, PerformanceMode } from './types';

export interface EcoSignals {
  desktopOccluded: boolean;
  fullscreenActive: boolean;
  onBattery: boolean;
  batteryPercent: number | null;
}

export interface ResolvedEcoState {
  effectivePerformanceMode: PerformanceMode;
  frozen: boolean;
  reason: string;
}

export type DockVisibilityState = 'hidden' | 'tucked' | 'visible';

export interface DockVisibilitySignals {
  dockObstructed: boolean;
  dockPeeked: boolean;
  fullscreenActive: boolean;
  studioEnabled: boolean;
}

/**
 * Resolves the effective runtime performance tier and freeze state from user Eco preferences
 * and live OS signals (occlusion, fullscreen, battery).
 */
export function resolveRuntimeEcoState(eco: EcoConfig, signals: EcoSignals): ResolvedEcoState {
  if (!eco.studioEnabled) {
    return {
      effectivePerformanceMode: 'ultraLight',
      frozen: true,
      reason: 'studio-disabled',
    };
  }

  let effectivePerformanceMode: PerformanceMode = eco.performanceMode;
  let batteryReason: string | null = null;

  if (eco.autoEcoOnBattery && signals.onBattery) {
    const hasBatteryPct =
      typeof signals.batteryPercent === 'number' && Number.isFinite(signals.batteryPercent);
    if (hasBatteryPct && signals.batteryPercent! <= eco.batteryThresholdPct) {
      effectivePerformanceMode = 'ultraLight';
      batteryReason = 'battery-low';
    } else if (effectivePerformanceMode === 'epic') {
      effectivePerformanceMode = 'balanced';
      batteryReason = 'battery-saver';
    }
  }

  if (eco.pauseOnFullscreen && signals.fullscreenActive) {
    return {
      effectivePerformanceMode,
      frozen: true,
      reason: 'fullscreen',
    };
  }

  if (eco.pauseWhenOccluded && signals.desktopOccluded) {
    return {
      effectivePerformanceMode,
      frozen: true,
      reason: 'occluded',
    };
  }

  return {
    effectivePerformanceMode,
    frozen: false,
    reason: batteryReason ?? 'active',
  };
}

/**
 * Resolves whether the floating Hybrid Dock should be completely hidden, tucked to the bottom
 * edge trigger, or fully visible.
 */
export function resolveDockVisibilityState(
  dock: Pick<DockConfig, 'enabled' | 'mode'>,
  signals: DockVisibilitySignals,
): DockVisibilityState {
  if (!signals.studioEnabled || !dock.enabled || dock.mode === 'hidden') {
    return 'hidden';
  }
  if (signals.fullscreenActive) {
    return 'hidden';
  }
  if (dock.mode === 'always') {
    return 'visible';
  }
  if (dock.mode === 'desktop') {
    return signals.dockObstructed ? 'hidden' : 'visible';
  }
  // 'smart' mode: visible on unobstructed desktop, tucked behind windows until edge-peeked
  if (signals.dockObstructed && !signals.dockPeeked) {
    return 'tucked';
  }
  return 'visible';
}

/**
 * Returns the target canvas animation frame rate for Living Atmosphere & Horizon Audio layers.
 * Returns 0 when frozen or in ultraLight mode so the renderer consumes zero GPU/CPU cycles.
 */
export function getTargetCanvasFps(mode: PerformanceMode, frozen: boolean): number {
  if (frozen || mode === 'ultraLight') {
    return 0;
  }
  if (mode === 'balanced') {
    return 24;
  }
  return 30;
}

/**
 * Returns the recommended native telemetry polling interval (in ms) for a given runtime eco state.
 */
export function getTelemetryIntervalMs(mode: PerformanceMode, frozen: boolean): number {
  if (frozen) {
    return 10000;
  }
  if (mode === 'ultraLight') {
    return 4000;
  }
  if (mode === 'balanced') {
    return 2000;
  }
  return 1000;
}
