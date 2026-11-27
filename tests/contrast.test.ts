import { describe, expect, it } from 'vitest';
import { computeLuminance, resolveAutoTheme } from '../src/lib/contrast';

describe('contrast', () => {
  it('computes WCAG relative luminance accurately across RGB bounds', () => {
    expect(computeLuminance(0, 0, 0)).toBe(0);
    expect(computeLuminance(255, 255, 255)).toBeCloseTo(1, 6);
    expect(computeLuminance(255, 0, 0)).toBeCloseTo(0.2126, 4);
    expect(computeLuminance(0, 255, 0)).toBeCloseTo(0.7152, 4);
    expect(computeLuminance(0, 0, 255)).toBeCloseTo(0.0722, 4);

    // Clamps out-of-range channel values
    expect(computeLuminance(-20, -1, 0)).toBe(0);
    expect(computeLuminance(300, 260, 255)).toBeCloseTo(1, 6);

    // Warm neutral beige wallpaper (#E8DFD1) should be bright (>= 0.52)
    expect(computeLuminance(232, 223, 209)).toBeGreaterThanOrEqual(0.52);
  });

  it('resolves auto theme using >= 0.52 luminance threshold and honors explicit modes', () => {
    expect(resolveAutoTheme(0.52, 'auto')).toBe('light');
    expect(resolveAutoTheme(0.85, 'auto')).toBe('light');
    expect(resolveAutoTheme(1, 'auto')).toBe('light');

    expect(resolveAutoTheme(0.5199, 'auto')).toBe('dark');
    expect(resolveAutoTheme(0.25, 'auto')).toBe('dark');
    expect(resolveAutoTheme(0, 'auto')).toBe('dark');

    expect(resolveAutoTheme(0, 'light')).toBe('light');
    expect(resolveAutoTheme(1, 'dark')).toBe('dark');
  });
});
