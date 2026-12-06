use crate::displays::PhysicalDisplayInfo;
use liquid_core::{DisplayRect, InteractiveRect, WindowKind};
use liquid_desktop_win32::WindowPinner;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

#[cfg(windows)]
use windows::Win32::Foundation::POINT;
#[cfg(windows)]
use windows::Win32::UI::WindowsAndMessaging::GetCursorPos;

const TICK_INTERVAL_MOVING: Duration = Duration::from_millis(25);
const TICK_INTERVAL_ACTIVE: Duration = Duration::from_millis(33);
const TICK_INTERVAL_IDLE: Duration = Duration::from_millis(110);
const STATIONARY_RELAX_AFTER: Duration = Duration::from_millis(250);

// Island top-edge dwell peek constants
pub const EDGE_TRIGGER_HALF_WIDTH: f64 = 95.0;
pub const EDGE_TRIGGER_TOP_PX: f64 = 3.0;
pub const EDGE_TRIGGER_DWELL_MS: u64 = 180;
pub const EDGE_TRIGGER_MAX_DRIFT_X: f64 = 48.0;
pub const PEEK_CORRIDOR_HALF_WIDTH: f64 = 150.0;
pub const PEEK_CORRIDOR_HEIGHT: f64 = 64.0;
pub const PEEK_LEAVE_DELAY_MS: u64 = 320;

// Dock bottom-edge dwell peek constants
pub const DOCK_MAX_WIDTH: f64 = 1760.0;
pub const DOCK_EDGE_TRIGGER_BOTTOM_PX: f64 = 20.0;
pub const DOCK_EDGE_DWELL_MS: u64 = 120;
pub const DOCK_EDGE_MAX_DRIFT_X: f64 = 96.0;
pub const DOCK_PEEK_CORRIDOR_HEIGHT: f64 = 118.0;
pub const DOCK_PEEK_LEAVE_DELAY_MS: u64 = 380;

pub type PeekChangedCallback = Arc<dyn Fn(bool) + Send + Sync>;

#[derive(Debug, Clone, Default)]
struct WindowHitState {
    hwnd: isize,
    origin_phys_x: i32,
    origin_phys_y: i32,
    width_phys: i32,
    height_phys: i32,
    scale_factor: f64,
    rects: Vec<InteractiveRect>,
    non_interactive: bool,
    force_interactive: bool,
    last_click_through: Option<bool>,
}

impl WindowHitState {
    fn is_point_inside_window(&self, px: i32, py: i32) -> bool {
        self.width_phys > 0
            && self.height_phys > 0
            && px >= self.origin_phys_x
            && px < self.origin_phys_x.saturating_add(self.width_phys)
            && py >= self.origin_phys_y
            && py < self.origin_phys_y.saturating_add(self.height_phys)
    }

    fn compute_should_ignore_mouse(&self, px: i32, py: i32) -> bool {
        if self.non_interactive {
            return true;
        }
        if self.force_interactive && self.is_point_inside_window(px, py) {
            return false;
        }
        !point_hits_interactive_rects(
            px,
            py,
            self.origin_phys_x,
            self.origin_phys_y,
            self.scale_factor,
            &self.rects,
        )
    }

    /// Resolves a manual `set_ignore_mouse(kind, ignore)` IPC call from React while keeping
    /// `last_click_through` strictly synchronized with the physical cursor & `InteractiveRect`s.
    ///
    /// Returns `Some(next_ignore)` only when `WS_EX_TRANSPARENT` actually needs to change.
    fn resolve_manual_ignore_mouse(
        &mut self,
        requested_ignore: bool,
        cursor_phys: Option<(i32, i32)>,
    ) -> Option<bool> {
        let desired_ignore = if self.non_interactive {
            true
        } else if !requested_ignore {
            false
        } else if let Some((px, py)) = cursor_phys {
            // Do not re-enable click-through if the physical cursor is still inside an active
            // padded InteractiveRect or inside a force-interactive window (e.g., expanded Island).
            self.compute_should_ignore_mouse(px, py)
        } else {
            !self.force_interactive
        };

        if self.last_click_through == Some(desired_ignore) {
            None
        } else {
            self.last_click_through = Some(desired_ignore);
            Some(desired_ignore)
        }
    }
}

/// Pure hit-test function checking whether physical cursor `(px, py)` falls inside any
/// client-space DIP `InteractiveRect` of a window at `(origin_phys_x, origin_phys_y)`.
pub fn point_hits_interactive_rects(
    px: i32,
    py: i32,
    origin_phys_x: i32,
    origin_phys_y: i32,
    scale_factor: f64,
    rects: &[InteractiveRect],
) -> bool {
    if rects.is_empty() {
        return false;
    }
    let sf = if scale_factor.is_finite() && scale_factor > 0.25 {
        scale_factor
    } else {
        1.0
    };
    let rel_dip_x = f64::from(px - origin_phys_x) / sf;
    let rel_dip_y = f64::from(py - origin_phys_y) / sf;

    rects.iter().any(|r| {
        r.width > 0.0
            && r.height > 0.0
            && rel_dip_x >= r.x
            && rel_dip_x <= r.x + r.width
            && rel_dip_y >= r.y
            && rel_dip_y <= r.y + r.height
    })
}

/// Pure state machine for top-edge Island dwell peek and bottom-edge Dock dwell peek.
#[derive(Debug, Default)]
pub struct EdgePeekStateMachine {
    pub island_auto_hide_active: bool,
    pub island_expanded: bool,
    pub island_peeked: bool,
    island_hover_since: Option<Instant>,
    island_hover_start_x: f64,
    island_leave_since: Option<Instant>,

    pub dock_auto_hide_active: bool,
    pub dock_popover_open: bool,
    pub fullscreen_active: bool,
    pub dock_peeked: bool,
    dock_hover_since: Option<Instant>,
    dock_hover_start_x: f64,
    dock_leave_since: Option<Instant>,
}

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct EdgePeekTransitions {
    pub island_peek_changed: Option<bool>,
    pub dock_peek_changed: Option<bool>,
}

impl EdgePeekStateMachine {
    pub fn has_active_timer(&self) -> bool {
        self.island_hover_since.is_some()
            || self.island_leave_since.is_some()
            || self.dock_hover_since.is_some()
            || self.dock_leave_since.is_some()
    }

    pub fn reset_island_timers(&mut self) {
        self.island_hover_since = None;
        self.island_leave_since = None;
    }

    pub fn reset_dock_timers(&mut self) {
        self.dock_hover_since = None;
        self.dock_leave_since = None;
    }

    pub fn is_cursor_in_dock_peek_corridor(
        cursor_dip_x: f64,
        cursor_dip_y: f64,
        work_area_dip: DisplayRect,
    ) -> bool {
        let wa_x = f64::from(work_area_dip.x);
        let wa_y = f64::from(work_area_dip.y);
        let wa_w = f64::from(work_area_dip.width);
        let wa_h = f64::from(work_area_dip.height);
        let bottom_edge = wa_y + wa_h;
        let dock_w = (wa_w.round() - 24.0).clamp(360.0, DOCK_MAX_WIDTH);
        let half_w = (dock_w / 2.0).max(180.0);
        let center_x = wa_x + wa_w / 2.0;

        cursor_dip_x >= center_x - half_w - 24.0
            && cursor_dip_x <= center_x + half_w + 24.0
            && cursor_dip_y >= bottom_edge - DOCK_PEEK_CORRIDOR_HEIGHT
            && cursor_dip_y <= bottom_edge + 8.0
    }

    pub fn tick(
        &mut self,
        cursor_dip_x: f64,
        cursor_dip_y: f64,
        work_area_dip: DisplayRect,
        now: Instant,
    ) -> EdgePeekTransitions {
        let mut transitions = EdgePeekTransitions::default();

        // 1. Dynamic Island top-edge dwell peek
        if self.island_auto_hide_active && !self.island_expanded && !self.fullscreen_active {
            let wa_x = f64::from(work_area_dip.x);
            let wa_y = f64::from(work_area_dip.y);
            let wa_w = f64::from(work_area_dip.width);
            let center_x = wa_x + wa_w / 2.0;

            if !self.island_peeked {
                let in_edge_strip = cursor_dip_x >= center_x - EDGE_TRIGGER_HALF_WIDTH
                    && cursor_dip_x <= center_x + EDGE_TRIGGER_HALF_WIDTH
                    && cursor_dip_y >= wa_y - 1.0
                    && cursor_dip_y <= wa_y + EDGE_TRIGGER_TOP_PX;

                if in_edge_strip {
                    match self.island_hover_since {
                        None => {
                            self.island_hover_since = Some(now);
                            self.island_hover_start_x = cursor_dip_x;
                        }
                        Some(since) => {
                            if (cursor_dip_x - self.island_hover_start_x).abs()
                                > EDGE_TRIGGER_MAX_DRIFT_X
                            {
                                self.island_hover_since = Some(now);
                                self.island_hover_start_x = cursor_dip_x;
                            } else if now.saturating_duration_since(since)
                                >= Duration::from_millis(EDGE_TRIGGER_DWELL_MS)
                            {
                                self.island_peeked = true;
                                self.island_hover_since = None;
                                self.island_leave_since = None;
                                transitions.island_peek_changed = Some(true);
                            }
                        }
                    }
                } else {
                    self.island_hover_since = None;
                }
            } else {
                let in_corridor = cursor_dip_x >= center_x - PEEK_CORRIDOR_HALF_WIDTH
                    && cursor_dip_x <= center_x + PEEK_CORRIDOR_HALF_WIDTH
                    && cursor_dip_y >= wa_y - 1.0
                    && cursor_dip_y <= wa_y + PEEK_CORRIDOR_HEIGHT;

                if in_corridor {
                    self.island_leave_since = None;
                } else {
                    match self.island_leave_since {
                        None => self.island_leave_since = Some(now),
                        Some(since) => {
                            if now.saturating_duration_since(since)
                                >= Duration::from_millis(PEEK_LEAVE_DELAY_MS)
                            {
                                self.island_peeked = false;
                                self.island_leave_since = None;
                                self.island_hover_since = None;
                                transitions.island_peek_changed = Some(false);
                            }
                        }
                    }
                }
            }
        } else {
            self.reset_island_timers();
        }

        // 2. Liquid Glass Dock bottom-edge dwell peek
        if self.dock_auto_hide_active {
            if self.fullscreen_active {
                self.dock_hover_since = None;
                self.dock_leave_since = None;
                if self.dock_peeked {
                    self.dock_peeked = false;
                    transitions.dock_peek_changed = Some(false);
                }
            } else if self.dock_popover_open {
                self.dock_leave_since = None;
                if !self.dock_peeked {
                    self.dock_peeked = true;
                    transitions.dock_peek_changed = Some(true);
                }
            } else {
                let wa_x = f64::from(work_area_dip.x);
                let wa_y = f64::from(work_area_dip.y);
                let wa_w = f64::from(work_area_dip.width);
                let wa_h = f64::from(work_area_dip.height);
                let bottom_edge = wa_y + wa_h;
                let dock_w = (wa_w.round() - 24.0).clamp(360.0, DOCK_MAX_WIDTH);
                let half_w = (dock_w / 2.0).max(180.0);
                let center_x = wa_x + wa_w / 2.0;

                if !self.dock_peeked {
                    let in_bottom_strip = cursor_dip_x >= center_x - half_w
                        && cursor_dip_x <= center_x + half_w
                        && cursor_dip_y >= bottom_edge - DOCK_EDGE_TRIGGER_BOTTOM_PX
                        && cursor_dip_y <= bottom_edge + 8.0;

                    if in_bottom_strip {
                        match self.dock_hover_since {
                            None => {
                                self.dock_hover_since = Some(now);
                                self.dock_hover_start_x = cursor_dip_x;
                            }
                            Some(since) => {
                                if (cursor_dip_x - self.dock_hover_start_x).abs()
                                    > DOCK_EDGE_MAX_DRIFT_X
                                {
                                    self.dock_hover_since = Some(now);
                                    self.dock_hover_start_x = cursor_dip_x;
                                } else if now.saturating_duration_since(since)
                                    >= Duration::from_millis(DOCK_EDGE_DWELL_MS)
                                {
                                    self.dock_peeked = true;
                                    self.dock_hover_since = None;
                                    self.dock_leave_since = None;
                                    transitions.dock_peek_changed = Some(true);
                                }
                            }
                        }
                    } else {
                        self.dock_hover_since = None;
                    }
                } else {
                    let in_corridor = Self::is_cursor_in_dock_peek_corridor(
                        cursor_dip_x,
                        cursor_dip_y,
                        work_area_dip,
                    );

                    if in_corridor {
                        self.dock_leave_since = None;
                    } else {
                        match self.dock_leave_since {
                            None => self.dock_leave_since = Some(now),
                            Some(since) => {
                                if now.saturating_duration_since(since)
                                    >= Duration::from_millis(DOCK_PEEK_LEAVE_DELAY_MS)
                                {
                                    self.dock_peeked = false;
                                    self.dock_leave_since = None;
                                    self.dock_hover_since = None;
                                    transitions.dock_peek_changed = Some(false);
                                }
                            }
                        }
                    }
                }
            }
        } else {
            self.reset_dock_timers();
        }

        transitions
    }
}

struct HitTestInner {
    studio_enabled: bool,
    fullscreen_active: bool,
    active_display: Option<PhysicalDisplayInfo>,
    effective_auto_hide: bool,
    desktop: WindowHitState,
    island: WindowHitState,
    dock: WindowHitState,
    edge: EdgePeekStateMachine,
    last_cursor: Option<(i32, i32)>,
    stationary_since: Instant,
    dirty: bool,
}

impl HitTestInner {
    fn all_windows_parked(&self) -> bool {
        self.desktop.non_interactive
            && self.island.non_interactive
            && self.dock.non_interactive
            && !self.edge.island_auto_hide_active
            && !self.edge.dock_auto_hide_active
    }

    fn is_active(&self) -> bool {
        self.studio_enabled && !self.fullscreen_active && !self.all_windows_parked()
    }

    fn slot_mut(&mut self, kind: WindowKind) -> &mut WindowHitState {
        match kind {
            WindowKind::Desktop => &mut self.desktop,
            WindowKind::Island => &mut self.island,
            WindowKind::Dock => &mut self.dock,
        }
    }

    fn is_dock_peek_corridor_fallback(&self, px: i32, py: i32) -> bool {
        if !self.edge.dock_peeked || !self.dock.rects.is_empty() || self.dock.non_interactive {
            return false;
        }
        let Some(disp) = &self.active_display else {
            return false;
        };
        let (dip_x, dip_y) = disp.physical_point_to_dip(px, py);
        let wa_dip = disp.effective_work_area_dip(self.effective_auto_hide);
        EdgePeekStateMachine::is_cursor_in_dock_peek_corridor(dip_x, dip_y, wa_dip)
    }

    fn evaluate_tick(
        &mut self,
        cursor: Option<(i32, i32)>,
        now: Instant,
    ) -> ([(isize, bool); 3], usize, EdgePeekTransitions, Duration) {
        let mut updates = [(0isize, false); 3];
        let mut update_count = 0usize;
        let mut transitions = EdgePeekTransitions::default();

        let Some((px, py)) = cursor else {
            self.dirty = false;
            return (updates, 0, transitions, TICK_INTERVAL_IDLE);
        };

        let cursor_moved = self.last_cursor != Some((px, py));
        if cursor_moved {
            self.last_cursor = Some((px, py));
            self.stationary_since = now;
        }
        let was_dirty = std::mem::replace(&mut self.dirty, false);

        if !cursor_moved && !was_dirty && !self.edge.has_active_timer() {
            let wait =
                if now.saturating_duration_since(self.stationary_since) >= STATIONARY_RELAX_AFTER {
                    TICK_INTERVAL_IDLE
                } else {
                    TICK_INTERVAL_ACTIVE
                };
            return (updates, 0, transitions, wait);
        }

        let disp_coords = self.active_display.as_ref().map(|disp| {
            (
                disp.physical_point_to_dip(px, py),
                disp.effective_work_area_dip(self.effective_auto_hide),
            )
        });
        let mut dock_peek_corridor_hit = false;
        if let Some(((dip_x, dip_y), wa_dip)) = disp_coords {
            transitions = self.edge.tick(dip_x, dip_y, wa_dip, now);
            if self.edge.dock_peeked && self.dock.rects.is_empty() {
                dock_peek_corridor_hit =
                    EdgePeekStateMachine::is_cursor_in_dock_peek_corridor(dip_x, dip_y, wa_dip);
            }
        }

        for (is_dock, slot) in [
            (false, &mut self.desktop),
            (false, &mut self.island),
            (true, &mut self.dock),
        ] {
            if slot.hwnd == 0 {
                continue;
            }
            let ignore = if is_dock && dock_peek_corridor_hit && !slot.non_interactive {
                false
            } else {
                slot.compute_should_ignore_mouse(px, py)
            };
            if slot.last_click_through != Some(ignore) {
                slot.last_click_through = Some(ignore);
                updates[update_count] = (slot.hwnd, ignore);
                update_count += 1;
            }
        }

        let wait = if cursor_moved {
            TICK_INTERVAL_MOVING
        } else if self.edge.has_active_timer() {
            TICK_INTERVAL_ACTIVE
        } else if now.saturating_duration_since(self.stationary_since) >= STATIONARY_RELAX_AFTER {
            TICK_INTERVAL_IDLE
        } else {
            TICK_INTERVAL_ACTIVE
        };

        (updates, update_count, transitions, wait)
    }
}

struct HitTestShared {
    inner: Mutex<HitTestInner>,
    condvar: Condvar,
    pinner: Arc<WindowPinner>,
    on_island_peek: PeekChangedCallback,
    on_dock_peek: PeekChangedCallback,
    disposed: AtomicBool,
}

/// Native Win32 adaptive cursor hit-test & edge dwell peek engine.
///
/// Parks completely on a `Condvar` (0% CPU) whenever Studio is disabled, a fullscreen
/// application is active, or all windows are non-interactive with no active edge-peek triggers.
pub struct HitTestCoordinator {
    shared: Arc<HitTestShared>,
    thread: Mutex<Option<JoinHandle<()>>>,
}

impl HitTestCoordinator {
    pub fn start<FI, FD>(
        pinner: Arc<WindowPinner>,
        on_island_peek: FI,
        on_dock_peek: FD,
    ) -> Arc<Self>
    where
        FI: Fn(bool) + Send + Sync + 'static,
        FD: Fn(bool) + Send + Sync + 'static,
    {
        let shared = Arc::new(HitTestShared {
            inner: Mutex::new(HitTestInner {
                studio_enabled: true,
                fullscreen_active: false,
                active_display: None,
                effective_auto_hide: false,
                desktop: WindowHitState::default(),
                island: WindowHitState::default(),
                dock: WindowHitState::default(),
                edge: EdgePeekStateMachine::default(),
                last_cursor: None,
                stationary_since: Instant::now(),
                dirty: true,
            }),
            condvar: Condvar::new(),
            pinner,
            on_island_peek: Arc::new(on_island_peek),
            on_dock_peek: Arc::new(on_dock_peek),
            disposed: AtomicBool::new(false),
        });

        let thread_shared = Arc::clone(&shared);
        let handle = thread::Builder::new()
            .name("liquid-hit-test".to_string())
            .spawn(move || run_hit_test_loop(thread_shared))
            .ok();

        Arc::new(Self {
            shared,
            thread: Mutex::new(handle),
        })
    }

    pub fn set_window_geometry(
        &self,
        kind: WindowKind,
        hwnd: isize,
        phys_rect: DisplayRect,
        scale_factor: f64,
    ) {
        let mut guard = self.shared.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.dirty = true;
        let slot = guard.slot_mut(kind);
        if slot.hwnd != hwnd {
            slot.last_click_through = None;
        }
        slot.hwnd = hwnd;
        slot.origin_phys_x = phys_rect.x;
        slot.origin_phys_y = phys_rect.y;
        slot.width_phys = phys_rect.width;
        slot.height_phys = phys_rect.height;
        slot.scale_factor = scale_factor;
        self.shared.condvar.notify_all();
    }

    pub fn clear_window(&self, kind: WindowKind) {
        let mut guard = self.shared.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.dirty = true;
        let slot = guard.slot_mut(kind);
        slot.hwnd = 0;
        slot.rects.clear();
        slot.last_click_through = None;
    }

    pub fn update_interactive_rects(&self, kind: WindowKind, rects: Vec<InteractiveRect>) {
        let mut guard = self.shared.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.dirty = true;
        let slot = guard.slot_mut(kind);
        slot.rects = rects;
        self.shared.condvar.notify_all();
    }

    pub fn init_window_click_through(&self, kind: WindowKind, hwnd: isize, ignore: bool) {
        if hwnd == 0 {
            return;
        }
        {
            let mut guard = self.shared.inner.lock().unwrap_or_else(|e| e.into_inner());
            guard.dirty = true;
            let slot = guard.slot_mut(kind);
            slot.hwnd = hwnd;
            slot.last_click_through = Some(ignore);
        }
        self.shared.pinner.set_click_through(hwnd, ignore);
        self.shared.condvar.notify_all();
    }

    pub fn force_click_through(&self, kind: WindowKind, ignore: bool) {
        let hwnd_to_update = {
            let mut guard = self.shared.inner.lock().unwrap_or_else(|e| e.into_inner());
            guard.dirty = true;
            let slot = guard.slot_mut(kind);
            if slot.hwnd != 0 && slot.last_click_through != Some(ignore) {
                slot.last_click_through = Some(ignore);
                Some(slot.hwnd)
            } else {
                None
            }
        };
        if let Some(hwnd) = hwnd_to_update {
            self.shared.pinner.set_click_through(hwnd, ignore);
        }
        self.shared.condvar.notify_all();
    }

    /// Re-applies the cached `last_click_through` Win32 extended style to `kind`'s HWND
    /// (e.g., after a `tauri`/`tao` window visibility or z-order call rewrites `GWL_EXSTYLE`).
    pub fn reapply_click_through(&self, kind: WindowKind) {
        let target = {
            let guard = self.shared.inner.lock().unwrap_or_else(|e| e.into_inner());
            let slot = match kind {
                WindowKind::Desktop => &guard.desktop,
                WindowKind::Island => &guard.island,
                WindowKind::Dock => &guard.dock,
            };
            slot.last_click_through
                .filter(|_| slot.hwnd != 0)
                .map(|ignore| (slot.hwnd, ignore))
        };
        if let Some((hwnd, ignore)) = target {
            self.shared.pinner.set_click_through(hwnd, ignore);
        }
    }

    pub fn set_ignore_mouse(&self, kind: WindowKind, ignore: bool) {
        let cursor_phys = get_cursor_pos_physical();
        let hwnd_to_update = {
            let mut guard = self.shared.inner.lock().unwrap_or_else(|e| e.into_inner());
            guard.dirty = true;
            let dock_corridor_keep_interactive = ignore
                && matches!(kind, WindowKind::Dock)
                && cursor_phys.is_some_and(|(px, py)| guard.is_dock_peek_corridor_fallback(px, py));
            let slot = guard.slot_mut(kind);
            if slot.hwnd == 0 {
                None
            } else if dock_corridor_keep_interactive {
                if slot.last_click_through != Some(false) {
                    slot.last_click_through = Some(false);
                    Some((slot.hwnd, false))
                } else {
                    None
                }
            } else {
                slot.resolve_manual_ignore_mouse(ignore, cursor_phys)
                    .map(|next_ignore| (slot.hwnd, next_ignore))
            }
        };
        if let Some((hwnd, next_ignore)) = hwnd_to_update {
            self.shared.pinner.set_click_through(hwnd, next_ignore);
        }
    }

    pub fn set_window_policy(
        &self,
        kind: WindowKind,
        non_interactive: bool,
        force_interactive: bool,
    ) {
        let cursor_phys = if !non_interactive && !force_interactive {
            get_cursor_pos_physical()
        } else {
            None
        };
        let hwnd_to_update = {
            let mut guard = self.shared.inner.lock().unwrap_or_else(|e| e.into_inner());
            let slot_changed = {
                let slot = guard.slot_mut(kind);
                slot.non_interactive != non_interactive
                    || slot.force_interactive != force_interactive
            };
            if slot_changed {
                guard.dirty = true;
            }
            let slot = guard.slot_mut(kind);
            slot.non_interactive = non_interactive;
            slot.force_interactive = force_interactive;
            if slot.hwnd == 0 {
                None
            } else if non_interactive {
                if slot.last_click_through != Some(true) {
                    slot.last_click_through = Some(true);
                    Some((slot.hwnd, true))
                } else {
                    None
                }
            } else if force_interactive {
                if slot.last_click_through != Some(false) {
                    slot.last_click_through = Some(false);
                    Some((slot.hwnd, false))
                } else {
                    None
                }
            } else if let Some((px, py)) = cursor_phys {
                let fallback_hit = matches!(kind, WindowKind::Dock)
                    && guard.is_dock_peek_corridor_fallback(px, py);
                let slot = guard.slot_mut(kind);
                let desired = if fallback_hit {
                    false
                } else {
                    slot.compute_should_ignore_mouse(px, py)
                };
                if slot.last_click_through != Some(desired) {
                    slot.last_click_through = Some(desired);
                    Some((slot.hwnd, desired))
                } else {
                    None
                }
            } else {
                None
            }
        };
        if let Some((hwnd, ignore)) = hwnd_to_update {
            self.shared.pinner.set_click_through(hwnd, ignore);
        }
        self.shared.condvar.notify_all();
    }

    pub fn set_display_context(&self, display: PhysicalDisplayInfo, effective_auto_hide: bool) {
        let mut guard = self.shared.inner.lock().unwrap_or_else(|e| e.into_inner());
        let changed = guard.active_display.as_ref() != Some(&display)
            || guard.effective_auto_hide != effective_auto_hide;
        if changed {
            guard.active_display = Some(display);
            guard.effective_auto_hide = effective_auto_hide;
            guard.dirty = true;
            self.shared.condvar.notify_all();
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub fn sync_runtime_flags(
        &self,
        studio_enabled: bool,
        fullscreen_active: bool,
        island_auto_hide_active: bool,
        island_expanded: bool,
        island_peeked: bool,
        dock_auto_hide_active: bool,
        dock_popover_open: bool,
        dock_peeked: bool,
    ) {
        let hwnds_to_park = {
            let mut guard = self.shared.inner.lock().unwrap_or_else(|e| e.into_inner());
            let flags_changed = guard.studio_enabled != studio_enabled
                || guard.fullscreen_active != fullscreen_active
                || guard.edge.island_auto_hide_active != island_auto_hide_active
                || guard.edge.island_expanded != island_expanded
                || guard.edge.island_peeked != island_peeked
                || guard.edge.dock_auto_hide_active != dock_auto_hide_active
                || guard.edge.dock_popover_open != dock_popover_open
                || guard.edge.dock_peeked != dock_peeked;
            if flags_changed {
                guard.dirty = true;
            }
            guard.studio_enabled = studio_enabled;
            guard.fullscreen_active = fullscreen_active;
            guard.edge.fullscreen_active = fullscreen_active;
            guard.edge.island_auto_hide_active = island_auto_hide_active;
            guard.edge.island_expanded = island_expanded;
            guard.edge.island_peeked = island_peeked;
            if !island_auto_hide_active || island_expanded {
                guard.edge.reset_island_timers();
            }
            guard.edge.dock_auto_hide_active = dock_auto_hide_active;
            guard.edge.dock_popover_open = dock_popover_open;
            guard.edge.dock_peeked = dock_peeked;
            if !dock_auto_hide_active {
                guard.edge.reset_dock_timers();
            }

            if !guard.is_active() {
                guard.last_cursor = None;
                guard.dirty = true;
                let inner = &mut *guard;
                let mut list = Vec::new();
                for slot in [&mut inner.desktop, &mut inner.island, &mut inner.dock] {
                    if slot.hwnd != 0 && slot.last_click_through != Some(true) {
                        slot.last_click_through = Some(true);
                        list.push(slot.hwnd);
                    }
                }
                list
            } else {
                Vec::new()
            }
        };

        for hwnd in hwnds_to_park {
            self.shared.pinner.set_click_through(hwnd, true);
        }
        self.shared.condvar.notify_all();
    }

    pub fn shutdown(&self) {
        if self.shared.disposed.swap(true, Ordering::AcqRel) {
            return;
        }
        self.shared.condvar.notify_all();
        let handle = self.thread.lock().unwrap_or_else(|e| e.into_inner()).take();
        if let Some(join) = handle {
            if join.thread().id() != thread::current().id() {
                let _ = join.join();
            }
        }
    }
}

impl Drop for HitTestCoordinator {
    fn drop(&mut self) {
        self.shutdown();
    }
}

#[cfg(windows)]
fn get_cursor_pos_physical() -> Option<(i32, i32)> {
    let mut pt = POINT::default();
    // SAFETY: `pt` is a valid mutable stack `POINT` passed to `GetCursorPos`.
    let ok = unsafe { GetCursorPos(&mut pt) };
    if ok.is_ok() {
        Some((pt.x, pt.y))
    } else {
        None
    }
}

#[cfg(not(windows))]
fn get_cursor_pos_physical() -> Option<(i32, i32)> {
    None
}

fn run_hit_test_loop(shared: Arc<HitTestShared>) {
    loop {
        if shared.disposed.load(Ordering::Acquire) {
            return;
        }

        let (cursor_updates, update_count, edge_transitions, next_wait) = {
            let mut guard = shared.inner.lock().unwrap_or_else(|e| e.into_inner());
            if !guard.is_active() {
                guard.last_cursor = None;
                guard.dirty = true;
                while !shared.disposed.load(Ordering::Acquire) && !guard.is_active() {
                    guard = shared
                        .condvar
                        .wait(guard)
                        .unwrap_or_else(|e| e.into_inner());
                }
            }
            if shared.disposed.load(Ordering::Acquire) {
                return;
            }

            let cursor = get_cursor_pos_physical();
            guard.evaluate_tick(cursor, Instant::now())
        };

        for &(hwnd, ignore) in &cursor_updates[..update_count] {
            shared.pinner.set_click_through(hwnd, ignore);
        }
        if let Some(peeked) = edge_transitions.island_peek_changed {
            (shared.on_island_peek)(peeked);
        }
        if let Some(peeked) = edge_transitions.dock_peek_changed {
            (shared.on_dock_peek)(peeked);
        }

        let guard = shared.inner.lock().unwrap_or_else(|e| e.into_inner());
        if shared.disposed.load(Ordering::Acquire) {
            return;
        }
        if guard.is_active() {
            let _ = shared
                .condvar
                .wait_timeout(guard, next_wait)
                .unwrap_or_else(|e| e.into_inner());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn interactive_rect_hit_test_respects_dpi_and_origin() {
        let rects = vec![InteractiveRect {
            x: 100.0,
            y: 50.0,
            width: 300.0,
            height: 200.0,
        }];
        // Window at physical (-2560, 0), 150% DPI -> rect covers phys x: [-2410, -1960], y: [75, 375]
        assert!(point_hits_interactive_rects(
            -2200, 150, -2560, 0, 1.5, &rects
        ));
        assert!(!point_hits_interactive_rects(
            -2500, 150, -2560, 0, 1.5, &rects
        ));
        assert!(!point_hits_interactive_rects(
            -2200, 20, -2560, 0, 1.5, &rects
        ));
    }

    #[test]
    fn island_edge_dwell_triggers_after_180ms_and_leaves_after_320ms() {
        let mut sm = EdgePeekStateMachine {
            island_auto_hide_active: true,
            ..EdgePeekStateMachine::default()
        };
        let wa = DisplayRect {
            x: 0,
            y: 0,
            width: 1920,
            height: 1080,
        };
        let t0 = Instant::now();

        // Enter top-center strip (centerX = 960)
        assert_eq!(sm.tick(960.0, 1.0, wa, t0).island_peek_changed, None);
        // Before 180ms: not yet peeked
        assert_eq!(
            sm.tick(965.0, 1.0, wa, t0 + Duration::from_millis(120))
                .island_peek_changed,
            None
        );
        // Drift > 48px resets dwell timer
        assert_eq!(
            sm.tick(1020.0, 1.0, wa, t0 + Duration::from_millis(190))
                .island_peek_changed,
            None
        );
        // Hold steady for 180ms after drift reset -> triggers peek!
        assert_eq!(
            sm.tick(1025.0, 1.0, wa, t0 + Duration::from_millis(380))
                .island_peek_changed,
            Some(true)
        );
        assert!(sm.island_peeked);

        // Inside peek corridor keeps peek open
        assert_eq!(
            sm.tick(960.0, 50.0, wa, t0 + Duration::from_millis(800))
                .island_peek_changed,
            None
        );
        // Leave corridor -> starts leave timer
        assert_eq!(
            sm.tick(960.0, 200.0, wa, t0 + Duration::from_millis(900))
                .island_peek_changed,
            None
        );
        // After 320ms outside corridor -> hides peek
        assert_eq!(
            sm.tick(960.0, 200.0, wa, t0 + Duration::from_millis(1230))
                .island_peek_changed,
            Some(false)
        );
        assert!(!sm.island_peeked);
    }

    #[test]
    fn dock_edge_dwell_triggers_after_120ms_and_leaves_after_380ms() {
        let mut sm = EdgePeekStateMachine {
            dock_auto_hide_active: true,
            ..EdgePeekStateMachine::default()
        };
        let wa = DisplayRect {
            x: 0,
            y: 0,
            width: 1920,
            height: 1080,
        };
        let t0 = Instant::now();

        assert_eq!(sm.tick(960.0, 1078.0, wa, t0).dock_peek_changed, None);
        assert_eq!(
            sm.tick(965.0, 1078.0, wa, t0 + Duration::from_millis(130))
                .dock_peek_changed,
            Some(true)
        );
        assert!(sm.dock_peeked);

        // Leave corridor (y < 1080 - 118 = 962)
        assert_eq!(
            sm.tick(960.0, 700.0, wa, t0 + Duration::from_millis(200))
                .dock_peek_changed,
            None
        );
        assert_eq!(
            sm.tick(960.0, 700.0, wa, t0 + Duration::from_millis(590))
                .dock_peek_changed,
            Some(false)
        );
        assert!(!sm.dock_peeked);
    }

    #[test]
    fn dock_edge_trigger_zone_respects_widened_bottom_strip() {
        let mut sm = EdgePeekStateMachine {
            dock_auto_hide_active: true,
            ..EdgePeekStateMachine::default()
        };
        let wa = DisplayRect {
            x: 0,
            y: 0,
            width: 1920,
            height: 1080,
        };
        let t0 = Instant::now();

        // 25px above bottom (outside the 20px bottom trigger strip) must NOT trigger even after 200ms
        assert_eq!(sm.tick(960.0, 1055.0, wa, t0).dock_peek_changed, None);
        assert_eq!(
            sm.tick(960.0, 1055.0, wa, t0 + Duration::from_millis(200))
                .dock_peek_changed,
            None
        );
        assert!(!sm.dock_peeked);

        // 18px above bottom (inside the 20px strip) triggers after 120ms even with 80px X drift (< 96px)
        let t1 = t0 + Duration::from_millis(250);
        assert_eq!(sm.tick(960.0, 1062.0, wa, t1).dock_peek_changed, None);
        assert_eq!(
            sm.tick(1040.0, 1062.0, wa, t1 + Duration::from_millis(130))
                .dock_peek_changed,
            Some(true)
        );
        assert!(sm.dock_peeked);
    }

    #[test]
    fn manual_ignore_mouse_inside_padded_rect_does_not_desync_click_through() {
        // Widget at DIP (100, 100, 200x120) with 6px padding -> InteractiveRect (94, 94, 212x132)
        let mut slot = WindowHitState {
            hwnd: 0x1234,
            origin_phys_x: 0,
            origin_phys_y: 0,
            width_phys: 1920,
            height_phys: 1080,
            scale_factor: 1.0,
            rects: vec![InteractiveRect {
                x: 94.0,
                y: 94.0,
                width: 212.0,
                height: 132.0,
            }],
            non_interactive: false,
            force_interactive: false,
            last_click_through: Some(false),
        };

        // Cursor moves off DOM widget into 6px padding (x=96, y=120) -> React fires onPointerLeave
        // -> set_ignore_mouse(true). HitTestCoordinator MUST keep click-through OFF & synced!
        assert_eq!(
            slot.resolve_manual_ignore_mouse(true, Some((96, 120))),
            None
        );
        assert_eq!(slot.last_click_through, Some(false));
        assert!(!slot.compute_should_ignore_mouse(96, 120));

        // Cursor moves completely outside padded rect (x=50, y=50) -> click-through turns ON & syncs.
        assert_eq!(
            slot.resolve_manual_ignore_mouse(true, Some((50, 50))),
            Some(true)
        );
        assert_eq!(slot.last_click_through, Some(true));

        // Moving back into widget clears click-through cleanly on next tick (or manual false).
        assert!(!slot.compute_should_ignore_mouse(120, 120));
        assert_eq!(
            slot.resolve_manual_ignore_mouse(false, Some((120, 120))),
            Some(false)
        );
        assert_eq!(slot.last_click_through, Some(false));
    }

    #[test]
    fn manual_ignore_mouse_during_force_interactive_and_non_interactive_stays_synced() {
        let mut slot = WindowHitState {
            hwnd: 0x5678,
            origin_phys_x: 700,
            origin_phys_y: 0,
            width_phys: 520,
            height_phys: 380,
            scale_factor: 1.0,
            rects: Vec::new(),
            non_interactive: false,
            force_interactive: true,
            last_click_through: Some(false),
        };

        // While Island is force_interactive (expanded/peeked) and cursor is inside window,
        // React's onHoverInteractive(false) -> set_ignore_mouse(true) cannot stick click-through on.
        assert_eq!(
            slot.resolve_manual_ignore_mouse(true, Some((900, 120))),
            None
        );
        assert_eq!(slot.last_click_through, Some(false));

        // If cursor is outside the Island window, click-through CAN turn on and stays synced.
        assert_eq!(
            slot.resolve_manual_ignore_mouse(true, Some((100, 600))),
            Some(true)
        );
        assert_eq!(slot.last_click_through, Some(true));

        // When non_interactive is true (hidden/occluded/fullscreen), manual false is rejected.
        slot.non_interactive = true;
        slot.force_interactive = false;
        assert_eq!(
            slot.resolve_manual_ignore_mouse(false, Some((900, 120))),
            None
        );
        assert_eq!(slot.last_click_through, Some(true));
    }

    #[test]
    fn adaptive_tick_skips_stationary_math_relaxes_after_250ms_and_snaps_back_on_move() {
        use liquid_core::DisplayInfo;

        let t0 = Instant::now();
        let disp = PhysicalDisplayInfo {
            info: DisplayInfo {
                id: 1,
                label: "Primary".to_string(),
                is_primary: true,
                bounds: DisplayRect {
                    x: 0,
                    y: 0,
                    width: 1920,
                    height: 1080,
                },
                work_area: DisplayRect {
                    x: 0,
                    y: 0,
                    width: 1920,
                    height: 1032,
                },
                scale_factor: 1.0,
            },
            phys_bounds: DisplayRect {
                x: 0,
                y: 0,
                width: 1920,
                height: 1080,
            },
            phys_work_area: DisplayRect {
                x: 0,
                y: 0,
                width: 1920,
                height: 1032,
            },
        };

        let mut inner = HitTestInner {
            studio_enabled: true,
            fullscreen_active: false,
            active_display: Some(disp),
            effective_auto_hide: false,
            desktop: WindowHitState {
                hwnd: 0x101,
                origin_phys_x: 0,
                origin_phys_y: 0,
                width_phys: 1920,
                height_phys: 1032,
                scale_factor: 1.0,
                rects: vec![InteractiveRect {
                    x: 100.0,
                    y: 100.0,
                    width: 200.0,
                    height: 150.0,
                }],
                non_interactive: false,
                force_interactive: false,
                last_click_through: Some(true),
            },
            island: WindowHitState::default(),
            dock: WindowHitState::default(),
            edge: EdgePeekStateMachine {
                island_auto_hide_active: true,
                ..EdgePeekStateMachine::default()
            },
            last_cursor: None,
            stationary_since: t0,
            dirty: true,
        };

        // 1. First cursor observation inside widget rect -> updates click-through, snaps to 25ms
        let (updates, count, _, wait1) = inner.evaluate_tick(Some((150, 150)), t0);
        assert_eq!(count, 1);
        assert_eq!(updates[0], (0x101, false));
        assert_eq!(wait1, TICK_INTERVAL_MOVING);
        assert!(!inner.dirty);

        // 2. Stationary cursor at +100ms (< 250ms) -> skips math, keeps 33ms active wait
        let (_, count2, _, wait2) =
            inner.evaluate_tick(Some((150, 150)), t0 + Duration::from_millis(100));
        assert_eq!(count2, 0);
        assert_eq!(wait2, TICK_INTERVAL_ACTIVE);

        // 3. Stationary cursor at +260ms (>= 250ms) -> relaxes wait to 110ms
        let (_, count3, _, wait3) =
            inner.evaluate_tick(Some((150, 150)), t0 + Duration::from_millis(260));
        assert_eq!(count3, 0);
        assert_eq!(wait3, TICK_INTERVAL_IDLE);

        // 4. Rect update sets dirty=true -> re-evaluates even while stationary!
        inner.desktop.rects.clear();
        inner.dirty = true;
        let (updates4, count4, _, wait4) =
            inner.evaluate_tick(Some((150, 150)), t0 + Duration::from_millis(300));
        assert_eq!(count4, 1);
        assert_eq!(updates4[0], (0x101, true));
        assert_eq!(wait4, TICK_INTERVAL_IDLE);

        // 5. Moving cursor to top edge -> snaps back to 25ms & starts dwell timer; stationary dwell keeps 33ms
        let t_move = t0 + Duration::from_millis(400);
        let (_, _, tr_move, wait_move) = inner.evaluate_tick(Some((960, 1)), t_move);
        assert_eq!(tr_move.island_peek_changed, None);
        assert_eq!(wait_move, TICK_INTERVAL_MOVING);
        assert!(inner.edge.has_active_timer());

        let (_, _, tr_dwell, wait_dwell) =
            inner.evaluate_tick(Some((960, 1)), t_move + Duration::from_millis(100));
        assert_eq!(tr_dwell.island_peek_changed, None);
        assert_eq!(wait_dwell, TICK_INTERVAL_ACTIVE);

        let (_, _, tr_fire, _) =
            inner.evaluate_tick(Some((960, 1)), t_move + Duration::from_millis(190));
        assert_eq!(tr_fire.island_peek_changed, Some(true));
        assert!(!inner.edge.has_active_timer());
    }

    #[test]
    fn parks_when_all_windows_non_interactive_and_no_auto_hide_edges() {
        let mut inner = HitTestInner {
            studio_enabled: true,
            fullscreen_active: false,
            active_display: None,
            effective_auto_hide: false,
            desktop: WindowHitState {
                non_interactive: true,
                ..WindowHitState::default()
            },
            island: WindowHitState {
                non_interactive: true,
                ..WindowHitState::default()
            },
            dock: WindowHitState {
                non_interactive: true,
                ..WindowHitState::default()
            },
            edge: EdgePeekStateMachine::default(),
            last_cursor: None,
            stationary_since: Instant::now(),
            dirty: true,
        };

        assert!(!inner.is_active());

        // Enabling edge auto-hide keeps coordinator active for edge dwell detection
        inner.edge.island_auto_hide_active = true;
        assert!(inner.is_active());

        inner.edge.island_auto_hide_active = false;
        inner.desktop.non_interactive = false;
        assert!(inner.is_active());
    }
}
