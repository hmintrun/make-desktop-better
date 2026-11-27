import type { PomodoroDurations, PomodoroPhase, PomodoroState } from './types';

function getPhaseDurationSec(phase: PomodoroPhase, durations: PomodoroDurations): number {
  const minutes =
    phase === 'focus'
      ? durations.focusMin
      : phase === 'shortBreak'
        ? durations.shortBreakMin
        : durations.longBreakMin;
  return Math.max(1, Math.round(minutes * 60));
}

/**
 * Creates a fresh paused Pomodoro state initialized to the focus phase.
 */
export function createInitialPomodoro(
  durations: PomodoroDurations,
  todayStr: string,
): PomodoroState {
  const totalSec = getPhaseDurationSec('focus', durations);
  return {
    phase: 'focus',
    running: false,
    remainingSec: totalSec,
    totalSec,
    completedToday: 0,
    completedDate: todayStr,
    activeTaskId: null,
  };
}

/**
 * Advances the Pomodoro timer by one second, handling daily rollover and phase transitions.
 */
export function tickPomodoro(
  state: PomodoroState,
  durations: PomodoroDurations,
  todayStr: string,
): PomodoroState {
  const completedToday = state.completedDate === todayStr ? state.completedToday : 0;
  const completedDate = todayStr;

  if (!state.running) {
    if (completedToday === state.completedToday && completedDate === state.completedDate) {
      return state;
    }
    return {
      ...state,
      completedToday,
      completedDate,
    };
  }

  if (state.remainingSec > 1) {
    return {
      ...state,
      remainingSec: state.remainingSec - 1,
      completedToday,
      completedDate,
    };
  }

  if (state.phase === 'focus') {
    const nextCompleted = completedToday + 1;
    const nextPhase: PomodoroPhase = nextCompleted % 4 === 0 ? 'longBreak' : 'shortBreak';
    const nextTotalSec = getPhaseDurationSec(nextPhase, durations);
    return {
      ...state,
      phase: nextPhase,
      running: false,
      remainingSec: nextTotalSec,
      totalSec: nextTotalSec,
      completedToday: nextCompleted,
      completedDate,
    };
  }

  const nextTotalSec = getPhaseDurationSec('focus', durations);
  return {
    ...state,
    phase: 'focus',
    running: false,
    remainingSec: nextTotalSec,
    totalSec: nextTotalSec,
    completedToday,
    completedDate,
  };
}

/**
 * Switches to the requested Pomodoro phase, pausing the timer and resetting its countdown.
 */
export function switchPomodoroPhase(
  state: PomodoroState,
  phase: PomodoroPhase,
  durations: PomodoroDurations,
): PomodoroState {
  const totalSec = getPhaseDurationSec(phase, durations);
  return {
    ...state,
    phase,
    running: false,
    remainingSec: totalSec,
    totalSec,
  };
}

/**
 * Toggles the Pomodoro timer between running and paused.
 */
export function togglePomodoroRunning(state: PomodoroState): PomodoroState {
  return {
    ...state,
    running: !state.running,
  };
}

/**
 * Resets the current Pomodoro phase countdown and pauses the timer.
 */
export function resetPomodoro(
  state: PomodoroState,
  durations: PomodoroDurations,
): PomodoroState {
  const totalSec = getPhaseDurationSec(state.phase, durations);
  return {
    ...state,
    running: false,
    remainingSec: totalSec,
    totalSec,
  };
}
