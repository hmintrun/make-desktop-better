// @vitest-environment node
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isTrustedRendererUrl, selectRendererTarget } from '../electron/renderer-target';
import { WeatherService } from '../electron/weather';

afterEach(() => vi.unstubAllGlobals());

describe('Electron renderer selection', () => {
  it('uses the built UI during normal launches and restricts each renderer to its exact entry', () => {
    const html = resolve('dist/index.html');
    const packaged = selectRendererTarget(true, true, html);
    expect(selectRendererTarget(false, false, html)).toEqual(packaged);
    expect(() => selectRendererTarget(false, false, null)).toThrow(/Missing renderer build/);
    expect(isTrustedRendererUrl(packaged, `${pathToFileURL(html)}#/dock`)).toBe(true);
    expect(isTrustedRendererUrl(packaged, String(pathToFileURL(resolve('other/index.html'))))).toBe(false);
    expect(isTrustedRendererUrl(packaged, 'http://127.0.0.1:5173/')).toBe(false);

    const development = selectRendererTarget(false, true, html);
    expect(isTrustedRendererUrl(development, 'http://127.0.0.1:5173/#/desktop')).toBe(true);
    expect(isTrustedRendererUrl(development, 'http://127.0.0.1:5173/another-page')).toBe(false);
  });
});

describe('Electron weather requests', () => {
  it('does not return or cache an older forecast after the city changes', async () => {
    const service = new WeatherService();
    const result = (temp: number) => Response.json({ current: { temperature_2m: temp } });
    let resolveOlder!: (response: Response) => void;
    const olderResponse = new Promise<Response>((resolve) => { resolveOlder = resolve; });
    const fetchWeather = vi.fn()
      .mockResolvedValueOnce(olderResponse)
      .mockResolvedValueOnce(result(19));
    vi.stubGlobal('fetch', fetchWeather);

    const oldCity = { name: 'Hà Nội', country: 'Việt Nam', lat: 21, lon: 106 };
    const newCity = { name: 'Đà Lạt', country: 'Việt Nam', lat: 12, lon: 108 };
    const older = service.getWeather(oldCity, true);
    expect(await service.getWeather(newCity, true)).toMatchObject({ cityName: 'Đà Lạt', tempC: 19 });
    resolveOlder(result(27));
    expect(await older).toBeNull();
    expect(await service.getWeather(newCity)).toMatchObject({ cityName: 'Đà Lạt', tempC: 19 });
    expect(fetchWeather).toHaveBeenCalledTimes(2);
  });
});
