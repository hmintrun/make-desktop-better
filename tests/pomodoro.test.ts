import { describe, expect, it } from 'vitest';
import {
  createInitialPomodoro,
  resetPomodoro,
  switchPomodoroPhase,
  tickPomodoro,
  togglePomodoroRunning,
} from '../src/lib/pomodoro';
import type { PomodoroDurations, PomodoroState } from '../src/lib/types';

const DURATIONS: PomodoroDurations = {
  focusMin: 25,
  shortBreakMin: 5,
  longBreakMin: 15,
};

const TODAY = '2026-11-25';
const NEXT_DAY = '2026-11-26';

describe('pomodoro', () => {
  it('creates an initial paused focus state', () => {
    const state = createInitialPomodoro(DURATIONS, TODAY);
    expect(state).toEqual({
      phase: 'focus',
      running: false,
      remainingSec: 25 * 60,
      totalSec: 25 * 60,
      completedToday: 0,
      completedDate: TODAY,
      activeTaskId: null,
    });
  });

  it('does not decrement when paused, but resets completedToday on daily rollover', () => {
    const paused: PomodoroState = {
      ...createInitialPomodoro(DURATIONS, TODAY),
      completedToday: 3,
      remainingSec: 1200,
    };

    expect(tickPomodoro(paused, DURATIONS, TODAY)).toBe(paused);

    const rolled = tickPomodoro(paused, DURATIONS, NEXT_DAY);
    expect(rolled.completedToday).toBe(0);
    expect(rolled.completedDate).toBe(NEXT_DAY);
    expect(rolled.remainingSec).toBe(1200);
  });

  it('decrements remainingSec by 1 while running and handles rollover mid-run', () => {
    const running: PomodoroState = {
      ...createInitialPomodoro(DURATIONS, TODAY),
      running: true,
      remainingSec: 10,
      completedToday: 2,
    };

    const next = tickPomodoro(running, DURATIONS, TODAY);
    expect(next.remainingSec).toBe(9);
    expect(next.completedToday).toBe(2);

    const nextDayTick = tickPomodoro(running, DURATIONS, NEXT_DAY);
    expect(nextDayTick.remainingSec).toBe(9);
    expect(nextDayTick.completedToday).toBe(0);
    expect(nextDayTick.completedDate).toBe(NEXT_DAY);
  });

  it('transitions focus -> shortBreak on 1st-3rd completions and focus -> longBreak on 4th', () => {
    const baseFinishing: PomodoroState = {
      phase: 'focus',
      running: true,
      remainingSec: 1,
      totalSec: 1500,
      completedToday: 0,
      completedDate: TODAY,
      activeTaskId: 'task-1',
    };

    const afterFirst = tickPomodoro(baseFinishing, DURATIONS, TODAY);
    expect(afterFirst).toEqual({
      phase: 'shortBreak',
      running: false,
      remainingSec: 5 * 60,
      totalSec: 5 * 60,
      completedToday: 1,
      completedDate: TODAY,
      activeTaskId: 'task-1',
    });

    const afterFourth = tickPomodoro({ ...baseFinishing, completedToday: 3 }, DURATIONS, TODAY);
    expect(afterFourth).toEqual({
      phase: 'longBreak',
      running: false,
      remainingSec: 15 * 60,
      totalSec: 15 * 60,
      completedToday: 4,
      completedDate: TODAY,
      activeTaskId: 'task-1',
    });

    // Rollover right on completion tick resets yesterday's 3 -> 0, then +1 = 1 -> shortBreak
    const rolledAtFinish = tickPomodoro({ ...baseFinishing, completedToday: 3 }, DURATIONS, NEXT_DAY);
    expect(rolledAtFinish.completedToday).toBe(1);
    expect(rolledAtFinish.completedDate).toBe(NEXT_DAY);
    expect(rolledAtFinish.phase).toBe('shortBreak');
  });

  it('transitions from shortBreak or longBreak back to focus without incrementing completedToday', () => {
    const shortFinishing: PomodoroState = {
      phase: 'shortBreak',
      running: true,
      remainingSec: 1,
      totalSec: 300,
      completedToday: 2,
      completedDate: TODAY,
      activeTaskId: 'task-2',
    };
    const nextFromShort = tickPomodoro(shortFinishing, DURATIONS, TODAY);
    expect(nextFromShort).toEqual({
      phase: 'focus',
      running: false,
      remainingSec: 25 * 60,
      totalSec: 25 * 60,
      completedToday: 2,
      completedDate: TODAY,
      activeTaskId: 'task-2',
    });

    const longFinishing: PomodoroState = {
      ...shortFinishing,
      phase: 'longBreak',
      totalSec: 900,
      completedToday: 4,
    };
    const nextFromLong = tickPomodoro(longFinishing, DURATIONS, TODAY);
    expect(nextFromLong.phase).toBe('focus');
    expect(nextFromLong.completedToday).toBe(4);
    expect(nextFromLong.running).toBe(false);
    expect(nextFromLong.remainingSec).toBe(25 * 60);
  });

  it('switches phases, toggles running, and resets cleanly', () => {
    const initial: PomodoroState = {
      ...createInitialPomodoro(DURATIONS, TODAY),
      running: true,
      remainingSec: 500,
      completedToday: 2,
      activeTaskId: 'task-9',
    };

    const switched = switchPomodoroPhase(initial, 'longBreak', DURATIONS);
    expect(switched).toEqual({
      phase: 'longBreak',
      running: false,
      remainingSec: 15 * 60,
      totalSec: 15 * 60,
      completedToday: 2,
      completedDate: TODAY,
      activeTaskId: 'task-9',
    });

    const started = togglePomodoroRunning(switched);
    expect(started.running).toBe(true);
    expect(switched.running).toBe(false);

    const tickedDown = { ...started, remainingSec: 42 };
    const reset = resetPomodoro(tickedDown, DURATIONS);
    expect(reset).toEqual({
      phase: 'longBreak',
      running: false,
      remainingSec: 15 * 60,
      totalSec: 15 * 60,
      completedToday: 2,
      completedDate: TODAY,
      activeTaskId: 'task-9',
    });
  });
});
