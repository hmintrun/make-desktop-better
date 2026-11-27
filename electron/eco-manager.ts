import { powerMonitor } from 'electron';
import { EventEmitter } from 'events';
import type {
  EcoConfig,
  PerformanceMode,
  TelemetryState,
  WorkspaceRuntimeState,
} from './store';

export interface EcoTelemetryPolicy {
  intervalMs: number;
  paused: boolean;
}

export interface EcoRuntimeSnapshot {
  runtime: WorkspaceRuntimeState;
  reason: string;
  telemetryIntervalMs: number;
  telemetryPaused: boolean;
}

function resolveEcoState(
  eco: EcoConfig,
  signals: {
    desktopOccluded: boolean;
    fullscreenActive: boolean;
    onBattery: boolean;
    batteryPercent: number | null;
  }
): { effectivePerformanceMode: PerformanceMode; frozen: boolean; reason: string } {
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
    const hasPct =
      typeof signals.batteryPercent === 'number' && Number.isFinite(signals.batteryPercent);
    if (hasPct && signals.batteryPercent! <= eco.batteryThresholdPct) {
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

function statesEqual(a: WorkspaceRuntimeState, b: WorkspaceRuntimeState): boolean {
  return (
    a.desktopOccluded === b.desktopOccluded &&
    a.fullscreenActive === b.fullscreenActive &&
    a.dockObstructed === b.dockObstructed &&
    a.dockPeeked === b.dockPeeked &&
    a.onBattery === b.onBattery &&
    a.effectivePerformanceMode === b.effectivePerformanceMode &&
    a.frozen === b.frozen &&
    a.studioEnabled === b.studioEnabled
  );
}

/**
 * Coordinates OS power state (AC vs Battery), live battery percentage, workspace occlusion /
 * fullscreen signals, and user Eco preferences to produce a single canonical WorkspaceRuntimeState.
 */
export class EcoManager extends EventEmitter {
  private ecoConfig: EcoConfig;
  private onBattery = false;
  private batteryPercent: number | null = null;
  private desktopOccluded = false;
  private fullscreenActive = false;
  private dockObstructed = false;
  private dockPeeked = false;
  private started = false;

  private runtime: WorkspaceRuntimeState;
  private reason = 'active';

  private readonly handleOnBattery = (): void => {
    this.onBattery = true;
    this.recompute();
  };

  private readonly handleOnAc = (): void => {
    this.onBattery = false;
    this.recompute();
  };

  constructor(initialEco: EcoConfig) {
    super();
    this.ecoConfig = { ...initialEco };
    this.runtime = this.computeNextState().runtime;
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    try {
      this.onBattery = powerMonitor.isOnBatteryPower();
    } catch {
      this.onBattery = false;
    }
    powerMonitor.on('on-battery', this.handleOnBattery);
    powerMonitor.on('on-ac', this.handleOnAc);
    this.recompute();
  }

  dispose(): void {
    if (!this.started) return;
    this.started = false;
    powerMonitor.removeListener('on-battery', this.handleOnBattery);
    powerMonitor.removeListener('on-ac', this.handleOnAc);
  }

  setEcoConfig(next: EcoConfig): void {
    this.ecoConfig = { ...next };
    this.recompute();
  }

  updateWorkspaceVisibility(signals: {
    desktopOccluded: boolean;
    fullscreenActive: boolean;
    dockObstructed: boolean;
  }): void {
    this.desktopOccluded = Boolean(signals.desktopOccluded);
    this.fullscreenActive = Boolean(signals.fullscreenActive);
    this.dockObstructed = Boolean(signals.dockObstructed);
    this.recompute();
  }

  setDockPeeked(peeked: boolean): void {
    const next = Boolean(peeked);
    if (this.dockPeeked === next) return;
    this.dockPeeked = next;
    this.recompute();
  }

  updateFromTelemetry(telemetry: TelemetryState): void {
    if (
      typeof telemetry.batteryPercent === 'number' &&
      Number.isFinite(telemetry.batteryPercent) &&
      telemetry.batteryPercent >= 0 &&
      telemetry.batteryPercent <= 100
    ) {
      this.batteryPercent = telemetry.batteryPercent;
    } else {
      this.batteryPercent = null;
    }
    if (typeof telemetry.batteryAcOnline === 'boolean') {
      // Only treat batteryAcOnline as battery discharge if a real battery exists
      if (this.batteryPercent !== null) {
        this.onBattery = !telemetry.batteryAcOnline;
      }
    }
    this.recompute();
  }

  getState(): WorkspaceRuntimeState {
    return { ...this.runtime };
  }

  getReason(): string {
    return this.reason;
  }

  getTelemetryPolicy(): EcoTelemetryPolicy {
    if (!this.runtime.studioEnabled) {
      return { intervalMs: 10000, paused: true };
    }
    if (this.runtime.frozen) {
      return { intervalMs: 10000, paused: false };
    }
    if (this.runtime.effectivePerformanceMode === 'ultraLight') {
      return { intervalMs: 4000, paused: false };
    }
    if (this.runtime.effectivePerformanceMode === 'balanced') {
      return { intervalMs: 2000, paused: false };
    }
    return { intervalMs: 1000, paused: false };
  }

  isAudioAllowed(islandActiveForMusic: boolean): boolean {
    if (!this.runtime.studioEnabled) {
      return false;
    }
    if (this.runtime.frozen && !islandActiveForMusic) {
      return false;
    }
    return true;
  }

  getSnapshot(): EcoRuntimeSnapshot {
    const policy = this.getTelemetryPolicy();
    return {
      runtime: this.getState(),
      reason: this.reason,
      telemetryIntervalMs: policy.intervalMs,
      telemetryPaused: policy.paused,
    };
  }

  private computeNextState(): { runtime: WorkspaceRuntimeState; reason: string } {
    const resolved = resolveEcoState(this.ecoConfig, {
      desktopOccluded: this.desktopOccluded,
      fullscreenActive: this.fullscreenActive,
      onBattery: this.onBattery,
      batteryPercent: this.batteryPercent,
    });

    return {
      runtime: {
        desktopOccluded: this.desktopOccluded,
        fullscreenActive: this.fullscreenActive,
        dockObstructed: this.dockObstructed,
        dockPeeked: this.dockPeeked,
        onBattery: this.onBattery,
        effectivePerformanceMode: resolved.effectivePerformanceMode,
        frozen: resolved.frozen,
        studioEnabled: this.ecoConfig.studioEnabled,
      },
      reason: resolved.reason,
    };
  }

  private recompute(): void {
    const prev = this.runtime;
    const prevReason = this.reason;
    const next = this.computeNextState();
    this.runtime = next.runtime;
    this.reason = next.reason;

    if (!statesEqual(prev, this.runtime) || prevReason !== this.reason) {
      this.emit('changed', this.getSnapshot());
    }
  }
}
