use crate::models::{EcoConfig, PerformanceMode, TelemetryState, WorkspaceRuntimeState};
use serde::{Deserialize, Serialize};
use tokio::sync::watch;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EcoTelemetryPolicy {
    pub interval_ms: u64,
    pub paused: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EcoRuntimeSnapshot {
    pub runtime: WorkspaceRuntimeState,
    pub reason: String,
    pub telemetry_interval_ms: u64,
    pub telemetry_paused: bool,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct EcoSignals {
    pub desktop_occluded: bool,
    pub fullscreen_active: bool,
    pub on_battery: bool,
    pub battery_percent: Option<f64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct WorkspaceVisibilitySignals {
    pub desktop_occluded: bool,
    pub fullscreen_active: bool,
    pub dock_obstructed: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedEcoState {
    pub effective_performance_mode: PerformanceMode,
    pub frozen: bool,
    pub reason: String,
}

pub fn resolve_eco_state(eco: &EcoConfig, signals: EcoSignals) -> ResolvedEcoState {
    if !eco.studio_enabled {
        return ResolvedEcoState {
            effective_performance_mode: PerformanceMode::UltraLight,
            frozen: true,
            reason: "studio-disabled".to_string(),
        };
    }

    let mut effective_performance_mode = eco.performance_mode;
    let mut battery_reason: Option<&'static str> = None;

    if eco.auto_eco_on_battery && signals.on_battery {
        if let Some(pct) = signals.battery_percent.filter(|p| p.is_finite()) {
            if pct <= f64::from(eco.battery_threshold_pct) {
                effective_performance_mode = PerformanceMode::UltraLight;
                battery_reason = Some("battery-low");
            } else if effective_performance_mode == PerformanceMode::Epic {
                effective_performance_mode = PerformanceMode::Balanced;
                battery_reason = Some("battery-saver");
            }
        } else if effective_performance_mode == PerformanceMode::Epic {
            effective_performance_mode = PerformanceMode::Balanced;
            battery_reason = Some("battery-saver");
        }
    }

    if eco.pause_on_fullscreen && signals.fullscreen_active {
        return ResolvedEcoState {
            effective_performance_mode,
            frozen: true,
            reason: "fullscreen".to_string(),
        };
    }

    if eco.pause_when_occluded && signals.desktop_occluded {
        return ResolvedEcoState {
            effective_performance_mode,
            frozen: true,
            reason: "occluded".to_string(),
        };
    }

    ResolvedEcoState {
        effective_performance_mode,
        frozen: false,
        reason: battery_reason.unwrap_or("active").to_string(),
    }
}

/// Coordinates OS power state (AC vs Battery), live battery percentage, workspace occlusion /
/// fullscreen signals, and user Eco preferences to produce a canonical `WorkspaceRuntimeState`.
pub struct EcoManager {
    eco_config: EcoConfig,
    on_battery: bool,
    battery_percent: Option<f64>,
    desktop_occluded: bool,
    fullscreen_active: bool,
    dock_obstructed: bool,
    dock_peeked: bool,
    runtime: WorkspaceRuntimeState,
    reason: String,
    tx: watch::Sender<EcoRuntimeSnapshot>,
}

impl EcoManager {
    pub fn new(initial_eco: EcoConfig) -> Self {
        let resolved = resolve_eco_state(
            &initial_eco,
            EcoSignals {
                desktop_occluded: false,
                fullscreen_active: false,
                on_battery: false,
                battery_percent: None,
            },
        );
        let runtime = WorkspaceRuntimeState {
            desktop_occluded: false,
            fullscreen_active: false,
            dock_obstructed: false,
            dock_peeked: false,
            on_battery: false,
            effective_performance_mode: resolved.effective_performance_mode,
            frozen: resolved.frozen,
            studio_enabled: initial_eco.studio_enabled,
        };
        let policy = compute_telemetry_policy(&runtime);
        let initial_snapshot = EcoRuntimeSnapshot {
            runtime,
            reason: resolved.reason.clone(),
            telemetry_interval_ms: policy.interval_ms,
            telemetry_paused: policy.paused,
        };
        let (tx, _) = watch::channel(initial_snapshot);

        Self {
            eco_config: initial_eco,
            on_battery: false,
            battery_percent: None,
            desktop_occluded: false,
            fullscreen_active: false,
            dock_obstructed: false,
            dock_peeked: false,
            runtime,
            reason: resolved.reason,
            tx,
        }
    }

    pub fn subscribe(&self) -> watch::Receiver<EcoRuntimeSnapshot> {
        self.tx.subscribe()
    }

    pub fn set_eco_config(&mut self, next: EcoConfig) -> Option<EcoRuntimeSnapshot> {
        self.eco_config = next;
        self.recompute()
    }

    pub fn set_on_battery(&mut self, on_battery: bool) -> Option<EcoRuntimeSnapshot> {
        self.on_battery = on_battery;
        self.recompute()
    }

    pub fn update_workspace_visibility(
        &mut self,
        signals: WorkspaceVisibilitySignals,
    ) -> Option<EcoRuntimeSnapshot> {
        self.desktop_occluded = signals.desktop_occluded;
        self.fullscreen_active = signals.fullscreen_active;
        self.dock_obstructed = signals.dock_obstructed;
        self.recompute()
    }

    pub fn set_dock_peeked(&mut self, peeked: bool) -> Option<EcoRuntimeSnapshot> {
        if self.dock_peeked == peeked {
            return None;
        }
        self.dock_peeked = peeked;
        self.recompute()
    }

    pub fn update_from_telemetry(
        &mut self,
        telemetry: &TelemetryState,
    ) -> Option<EcoRuntimeSnapshot> {
        if telemetry.battery_percent.is_finite()
            && (0.0..=100.0).contains(&telemetry.battery_percent)
        {
            self.battery_percent = Some(telemetry.battery_percent);
        } else {
            self.battery_percent = None;
        }

        // Only treat battery_ac_online as battery discharge if a real battery exists
        if self.battery_percent.is_some() {
            self.on_battery = !telemetry.battery_ac_online;
        }
        self.recompute()
    }

    pub fn get_state(&self) -> WorkspaceRuntimeState {
        self.runtime
    }

    pub fn get_reason(&self) -> &str {
        &self.reason
    }

    pub fn get_telemetry_policy(&self) -> EcoTelemetryPolicy {
        compute_telemetry_policy(&self.runtime)
    }

    pub fn is_audio_allowed(&self, island_active_for_music: bool) -> bool {
        if !self.runtime.studio_enabled
            || self.runtime.effective_performance_mode == PerformanceMode::UltraLight
        {
            return false;
        }
        if self.runtime.frozen && !island_active_for_music {
            return false;
        }
        true
    }

    pub fn get_snapshot(&self) -> EcoRuntimeSnapshot {
        let policy = self.get_telemetry_policy();
        EcoRuntimeSnapshot {
            runtime: self.runtime,
            reason: self.reason.clone(),
            telemetry_interval_ms: policy.interval_ms,
            telemetry_paused: policy.paused,
        }
    }

    fn compute_next_state(&self) -> (WorkspaceRuntimeState, String) {
        let resolved = resolve_eco_state(
            &self.eco_config,
            EcoSignals {
                desktop_occluded: self.desktop_occluded,
                fullscreen_active: self.fullscreen_active,
                on_battery: self.on_battery,
                battery_percent: self.battery_percent,
            },
        );
        let runtime = WorkspaceRuntimeState {
            desktop_occluded: self.desktop_occluded,
            fullscreen_active: self.fullscreen_active,
            dock_obstructed: self.dock_obstructed,
            dock_peeked: self.dock_peeked,
            on_battery: self.on_battery,
            effective_performance_mode: resolved.effective_performance_mode,
            frozen: resolved.frozen,
            studio_enabled: self.eco_config.studio_enabled,
        };
        (runtime, resolved.reason)
    }

    fn recompute(&mut self) -> Option<EcoRuntimeSnapshot> {
        let prev_runtime = self.runtime;
        let prev_reason = self.reason.clone();
        let (next_runtime, next_reason) = self.compute_next_state();
        self.runtime = next_runtime;
        self.reason = next_reason;

        if prev_runtime != self.runtime || prev_reason != self.reason {
            let snapshot = self.get_snapshot();
            let _ = self.tx.send(snapshot.clone());
            Some(snapshot)
        } else {
            None
        }
    }
}

fn compute_telemetry_policy(runtime: &WorkspaceRuntimeState) -> EcoTelemetryPolicy {
    if !runtime.studio_enabled {
        return EcoTelemetryPolicy {
            interval_ms: 10_000,
            paused: true,
        };
    }
    if runtime.frozen {
        return EcoTelemetryPolicy {
            interval_ms: 10_000,
            paused: false,
        };
    }
    match runtime.effective_performance_mode {
        PerformanceMode::UltraLight => EcoTelemetryPolicy {
            interval_ms: 4_000,
            paused: false,
        },
        PerformanceMode::Balanced => EcoTelemetryPolicy {
            interval_ms: 2_000,
            paused: false,
        },
        PerformanceMode::Epic => EcoTelemetryPolicy {
            interval_ms: 1_000,
            paused: false,
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_eco() -> EcoConfig {
        EcoConfig {
            performance_mode: PerformanceMode::Epic,
            pause_when_occluded: true,
            pause_on_fullscreen: true,
            auto_eco_on_battery: true,
            battery_threshold_pct: 30,
            studio_enabled: true,
        }
    }

    fn sample_telemetry(pct: f64, ac_online: bool) -> TelemetryState {
        TelemetryState {
            cpu_name: "Intel".to_string(),
            cpu_cores: 8,
            cpu_threads: 16,
            cpu_percent: 12.0,
            cpu_clock_ghz: 3.6,
            ram_used_gb: 8.0,
            ram_total_gb: 16.0,
            ram_percent: 50.0,
            gpu_name: "Iris Xe".to_string(),
            gpu_percent: 5.0,
            gpu_decode_percent: 0.0,
            gpu_mem_used_gb: 0.5,
            net_name: "Wi-Fi".to_string(),
            net_rx_bps: 1024.0,
            net_tx_bps: 512.0,
            battery_percent: pct,
            battery_charging: ac_online,
            battery_ac_online: ac_online,
            battery_life_sec: 7200,
            timestamp: 1_700_000_000_000,
        }
    }

    #[test]
    fn resolves_battery_saver_low_occlusion_fullscreen_and_disabled() {
        let mut mgr = EcoManager::new(sample_eco());
        assert_eq!(
            mgr.get_state().effective_performance_mode,
            PerformanceMode::Epic
        );
        assert_eq!(mgr.get_telemetry_policy().interval_ms, 1_000);
        assert!(!mgr.get_telemetry_policy().paused);

        // Discharging above threshold steps Epic -> Balanced
        let snap = mgr
            .update_from_telemetry(&sample_telemetry(65.0, false))
            .unwrap();
        assert_eq!(
            snap.runtime.effective_performance_mode,
            PerformanceMode::Balanced
        );
        assert_eq!(snap.reason, "battery-saver");
        assert_eq!(snap.telemetry_interval_ms, 2_000);

        // Dropping at/below threshold steps -> UltraLight
        let snap = mgr
            .update_from_telemetry(&sample_telemetry(30.0, false))
            .unwrap();
        assert_eq!(
            snap.runtime.effective_performance_mode,
            PerformanceMode::UltraLight
        );
        assert_eq!(snap.reason, "battery-low");
        assert_eq!(snap.telemetry_interval_ms, 4_000);
        assert!(!mgr.is_audio_allowed(true));

        // Occlusion freezes the desktop and retains the Ultra-Light audio gate
        let snap = mgr
            .update_workspace_visibility(WorkspaceVisibilitySignals {
                desktop_occluded: true,
                fullscreen_active: false,
                dock_obstructed: true,
            })
            .unwrap();
        assert!(snap.runtime.frozen);
        assert_eq!(snap.reason, "occluded");
        assert_eq!(snap.telemetry_interval_ms, 10_000);
        assert!(!mgr.is_audio_allowed(false));
        assert!(!mgr.is_audio_allowed(true));

        // Fullscreen takes precedence over occlusion
        let snap = mgr
            .update_workspace_visibility(WorkspaceVisibilitySignals {
                desktop_occluded: true,
                fullscreen_active: true,
                dock_obstructed: true,
            })
            .unwrap();
        assert!(snap.runtime.frozen);
        assert_eq!(snap.reason, "fullscreen");

        // Disabling studio pauses telemetry and blocks audio completely
        let mut disabled = sample_eco();
        disabled.studio_enabled = false;
        let snap = mgr.set_eco_config(disabled).unwrap();
        assert!(snap.runtime.frozen);
        assert!(snap.telemetry_paused);
        assert_eq!(snap.reason, "studio-disabled");
        assert!(!mgr.is_audio_allowed(true));
    }

    #[test]
    fn ultra_light_disables_audio_even_when_music_is_active() {
        let mut config = sample_eco();
        config.performance_mode = PerformanceMode::UltraLight;
        let mut mgr = EcoManager::new(config.clone());
        assert!(!mgr.is_audio_allowed(true));

        config.performance_mode = PerformanceMode::Balanced;
        mgr.set_eco_config(config);
        assert!(mgr.is_audio_allowed(true));
        mgr.update_workspace_visibility(WorkspaceVisibilitySignals {
            desktop_occluded: true,
            fullscreen_active: false,
            dock_obstructed: true,
        });
        assert!(!mgr.is_audio_allowed(false));
        assert!(mgr.is_audio_allowed(true));
    }

    #[test]
    fn desktop_pc_without_battery_ignores_ac_flag() {
        let mut mgr = EcoManager::new(sample_eco());
        // -1.0 battery_percent indicates no battery present
        let changed = mgr.update_from_telemetry(&sample_telemetry(-1.0, false));
        assert!(changed.is_none());
        assert!(!mgr.get_state().on_battery);
        assert_eq!(
            mgr.get_state().effective_performance_mode,
            PerformanceMode::Epic
        );
    }
}
