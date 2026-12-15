import { expect, test, type Page } from '@playwright/test';
import type { BootstrapState } from '../../src/shared/types';
import { buildFixtureState } from './fixture';

/** Load the built renderer with window.orb stubbed from a fixture. Returns page errors seen so far. */
async function openApp(page: Page, opts: { hash?: string; state?: Partial<BootstrapState> } = {}): Promise<string[]> {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console: ${m.text()}`);
  });
  await page.addInitScript(
    (json) => {
      const st = JSON.parse(json);
      const calls: Array<[string, unknown[]]> = [];
      (window as unknown as { __orbCalls: typeof calls }).__orbCalls = calls;
      const fixed: Record<string, (...args: unknown[]) => unknown> = {
        getBootstrap: async () => st,
        getHostHistory: async () => [],
        getHostRollups: async () => [],
        getStorageStats: async () => ({
          engine: 'sqlite',
          dbPath: 'C:/Users/me/AppData/Roaming/Orb/data/orb.db',
          sizeBytes: 1024,
          sampleCount: 10,
        }),
        refreshAdapters: async () => st.adapters,
      };
      (window as unknown as { orb: unknown }).orb = new Proxy(fixed, {
        get: (target, key: string) => {
          if (key in target) return target[key];
          if (key.startsWith('on')) return () => () => {};
          return async (...args: unknown[]) => {
            calls.push([key, args]);
            return null;
          };
        },
      });
    },
    JSON.stringify(buildFixtureState(opts.state)),
  );
  await page.goto(`/index.html${opts.hash ?? ''}`);
  // Wait for the bootstrap to render, so keyboard shortcuts are wired before a test presses them.
  if (!opts.hash) await expect(page.getByRole('button', { name: /^Pulse Matrix/ })).toBeVisible();
  return errors;
}

const calls = (page: Page) => page.evaluate(() => (window as unknown as { __orbCalls: Array<[string, unknown[]]> }).__orbCalls);

test('every view renders without errors', async ({ page }) => {
  const errors = await openApp(page);
  const main = page.locator('main');
  await expect(main.locator('canvas').first()).toBeVisible(); // 1: Orbital Radar
  const checks: Array<[string, RegExp]> = [
    ['2', /Showing 13 hosts/],
    ['3', /Deep Discovery Lab/],
    ['4', /Path Radar/],
    ['5', /Events, Alert Rules/],
    ['6', /Engine Options, Themes/],
  ];
  for (const [key, text] of checks) {
    await page.keyboard.press(key);
    await expect(main.getByText(text).first(), `view ${key}`).toBeVisible();
  }
  await page.keyboard.press('1');
  await expect(main.locator('canvas').first()).toBeVisible();
  expect(errors).toEqual([]);
});

test('host inspector shows IPv6 addresses and the snooze menu', async ({ page }) => {
  const errors = await openApp(page);
  await page.keyboard.press('2');
  await page.getByText('Home Router').first().click();
  const inspector = page.locator('aside').last();
  await expect(inspector.getByText('2001:db8::1')).toBeVisible();
  await inspector.getByRole('button', { name: /Snooze or mute/ }).click();
  await page.getByRole('menuitem', { name: 'Snooze 1 hour' }).click();
  const [[name, [id, patch]]] = (await calls(page)).filter(([n]) => n === 'updateHost');
  expect(name).toBe('updateHost');
  expect(id).toBe('net-lan::192.168.1.1');
  expect(patch).toMatchObject({ muted: false, mutedUntil: expect.any(Number) });
  await inspector.getByRole('button', { name: '30D' }).click();
  await expect(inspector.getByText('No hourly history yet')).toBeVisible();
  expect(errors).toEqual([]);
});

test("switching devices with probe settings open shows the new device's values", async ({ page }) => {
  const errors = await openApp(page);
  await page.keyboard.press('2');
  await page.getByText('Home Router').first().click();
  const inspector = page.locator('aside').last();
  await inspector.getByRole('button', { name: /Monitor Probe Configuration/ }).click();
  await expect(inspector.getByLabel('Interval (ms)')).toHaveValue('1000');
  await expect(inspector.getByLabel('TTL')).toHaveValue('32');
  await expect(inspector.getByLabel(/Slow above/)).toHaveValue('40');

  await page.getByText('device-2', { exact: true }).first().click();
  await expect(inspector.getByRole('heading', { name: 'device-2' })).toBeVisible();
  const interval = inspector.getByLabel('Interval (ms)');
  await expect(interval).not.toHaveValue('1000');
  await expect(inspector.getByLabel('TTL')).not.toHaveValue('32');
  await expect(inspector.getByLabel(/Slow above/)).toHaveValue('');

  // Leaving the box must save device-2's own interval, not the router's.
  await interval.focus();
  await interval.blur();
  const saved = (await calls(page)).filter(([n, [id]]) => n === 'updateHost' && id === 'net-lan::192.168.1.2');
  expect(saved).toHaveLength(1);
  expect(saved[0][1][1]).toMatchObject({ probe: { intervalMs: Number(await interval.inputValue()) } });
  expect(Number(await interval.inputValue())).not.toBe(1000);
  expect(errors).toEqual([]);
});

test('a probe setting that gets clamped shows the value that was saved', async ({ page }) => {
  const errors = await openApp(page);
  await page.keyboard.press('2');
  await page.getByText('Home Router').first().click();
  const inspector = page.locator('aside').last();
  await inspector.getByRole('button', { name: /Monitor Probe Configuration/ }).click();

  const timeout = inspector.getByLabel('Timeout ms');
  await timeout.fill('50');
  await timeout.blur();
  await expect(timeout).toHaveValue('200');
  const slow = inspector.getByLabel(/Slow above/);
  await slow.fill('0');
  await slow.blur();
  await expect(slow).toHaveValue('1');

  const saved = (await calls(page)).filter(([n, [id]]) => n === 'updateHost' && id === 'net-lan::192.168.1.1');
  expect(saved.map(([, [, patch]]) => patch)).toEqual([{ probe: expect.objectContaining({ timeoutMs: 200 }) }, { latencyThresholdMs: 1 }]);
  expect(errors).toEqual([]);
});

test('Deep Scan stays running across device switches and runs once', async ({ page }) => {
  const errors = await openApp(page);
  // Hold the scan open, as a real one takes several seconds.
  await page.evaluate(() => {
    const w = window as unknown as { orb: Record<string, unknown>; __orbCalls: Array<[string, unknown[]]> };
    w.orb.deepScanHost = (...args: unknown[]) => {
      w.__orbCalls.push(['deepScanHost', args]);
      return new Promise(() => {});
    };
  });
  await page.keyboard.press('2');
  await page.getByText('Home Router').first().click();
  const inspector = page.locator('aside').last();
  await inspector.getByRole('button', { name: 'Deep Scan' }).click();
  await expect(inspector.getByRole('button', { name: 'Scanning…' })).toBeDisabled();

  await page.getByText('device-2', { exact: true }).first().click();
  await expect(inspector.getByRole('button', { name: 'Deep Scan' })).toBeEnabled();
  await page.getByText('Home Router').first().click();
  await expect(inspector.getByRole('button', { name: 'Scanning…' })).toBeDisabled();
  expect((await calls(page)).filter(([n]) => n === 'deepScanHost')).toEqual([['deepScanHost', ['net-lan::192.168.1.1']]]);
  expect(errors).toEqual([]);
});

test('Deep Scan is off for a record whose address now belongs to another device', async ({ page }) => {
  const st = buildFixtureState();
  st.hosts[3] = { ...st.hosts[3], stale: true };
  const errors = await openApp(page, { state: { hosts: st.hosts } });
  await page.keyboard.press('2');
  await page.getByText('device-4', { exact: true }).first().click();
  const inspector = page.locator('aside').last();
  await expect(inspector.getByText(/Another device now uses 192.168.1.4/)).toBeVisible();
  await expect(inspector.getByRole('button', { name: 'Deep Scan' })).toBeDisabled();
  expect(errors).toEqual([]);
});

test('says why a device is not being watched after the adapter moved to another network', async ({ page }) => {
  const st = buildFixtureState();
  // The laptop is at a cafe: the adapter network is on another range than the devices found at home.
  const networks = st.networks.map((n) => (n.id === 'net-lan' ? { ...n, cidr: '10.0.0.0/24', sourceIp: '10.0.0.5' } : n));
  st.hosts[3] = { ...st.hosts[3], status: 'unknown' };
  const errors = await openApp(page, { state: { networks, hosts: st.hosts } });
  await page.keyboard.press('2');
  await page.getByText('device-4', { exact: true }).first().click();
  const inspector = page.locator('aside').last();
  await expect(inspector.getByText(/Away: Home LAN is on 10.0.0.0\/24 now, which does not include 192.168.1.4/)).toBeVisible();
  await expect(inspector.getByRole('button', { name: 'Deep Scan' })).toBeDisabled();
  expect(errors).toEqual([]);
});

test('Path Radar keeps your inputs across tabs and shares the source adapter', async ({ page }) => {
  const errors = await openApp(page);
  await page.keyboard.press('4');
  const main = page.locator('main');
  const tab = (name: RegExp) => main.getByRole('tab', { name });

  await main.getByLabel('Source Adapter').first().selectOption('192.168.1.50');
  await tab(/Path MTU/).click();
  await expect(tab(/Path MTU/)).toHaveAttribute('aria-selected', 'true');
  const mtuSource = main.getByLabel('Source Adapter').nth(1);
  await expect(mtuSource).toHaveValue('192.168.1.50');
  await main.getByLabel('Target IP or Hostname').fill('9.9.9.9');

  await tab(/Workbench/).click();
  await main.getByLabel('Ping target').fill('8.8.4.4');
  await tab(/Path MTU/).click();
  await expect(main.getByLabel('Target IP or Hostname')).toHaveValue('9.9.9.9');
  await main.getByRole('button', { name: /Discover Path MTU/ }).click();
  await tab(/Workbench/).click();
  await expect(main.getByLabel('Ping target')).toHaveValue('8.8.4.4');

  const mtu = (await calls(page)).filter(([n]) => n === 'runPathMtu');
  expect(mtu).toEqual([['runPathMtu', [{ target: '9.9.9.9', sourceIp: '192.168.1.50', maxMtu: 1500 }]]]);
  expect(errors).toEqual([]);
});

test('typing a quiet-hours time saves that time, once', async ({ page }) => {
  const errors = await openApp(page);
  await page.keyboard.press('6');
  const start = page.getByLabel('Quiet hours start');
  await expect(start).toHaveValue('22:00');
  await start.focus(); // lands on the hour; the AM/PM part stays PM
  await page.keyboard.type('1145');
  await start.blur();
  const saved = (await calls(page)).filter(([n]) => n === 'updateSettings');
  expect(saved).toEqual([['updateSettings', [{ quietHours: expect.objectContaining({ start: '23:45', end: '07:00' }) }]]]);
  expect(errors).toEqual([]);
});

test('Settings says who updates this copy, and only the direct build offers controls', async ({ page }) => {
  await openApp(page, { state: { update: { channel: 'store', state: 'idle' } } });
  await page.keyboard.press('6');
  const updates = page.getByRole('region', { name: 'Updates' });
  await expect(updates.getByRole('status')).toHaveText('The Microsoft Store keeps this copy up to date.');
  await expect(updates.getByRole('checkbox')).toHaveCount(0);
  await expect(updates.getByRole('button')).toHaveCount(0);

  await openApp(page, { state: { update: { channel: 'none', state: 'idle' } } });
  await page.keyboard.press('6');
  await expect(updates.getByRole('status')).toContainText("doesn't update itself");
  await expect(updates.getByRole('button')).toHaveCount(0);
});

test('a downloaded update can be installed now or left to install by itself', async ({ page }) => {
  const errors = await openApp(page, { state: { update: { channel: 'direct', state: 'ready', availableVersion: '0.2.0' } } });
  await page.keyboard.press('6');
  const updates = page.getByRole('region', { name: 'Updates' });
  await expect(updates.getByRole('status')).toHaveText('Version 0.2.0 is downloaded and installs by itself the next time Orb closes.');
  await expect(updates.getByRole('checkbox')).toBeChecked();

  await updates.getByRole('button', { name: 'Check now' }).click();
  await updates.getByRole('button', { name: 'Restart and update now' }).click();
  await updates.getByRole('checkbox').click();
  expect((await calls(page)).filter(([n]) => ['checkForUpdates', 'installUpdateNow', 'updateSettings'].includes(n))).toEqual([
    ['checkForUpdates', []],
    ['installUpdateNow', []],
    ['updateSettings', [{ autoUpdate: false }]],
  ]);
  expect(errors).toEqual([]);
});

test('a running sweep can be stopped from Discovery Lab', async ({ page }) => {
  const errors = await openApp(page);
  await page.keyboard.press('3');
  await expect(page.getByText('Sweeping 513-768 of 1,022 addresses · 3 found')).toBeVisible();
  await page.getByRole('button', { name: /Stop · 48%/ }).click();
  expect((await calls(page)).filter(([n]) => n === 'cancelScan')).toEqual([['cancelScan', ['net-lab']]]);
  expect(errors).toEqual([]);
});

test('says so when the probe engine is offline', async ({ page }) => {
  const errors = await openApp(page, { state: { engine: { ok: false, error: 'Native engine not found at C:/Orb/OrbEngine.exe.' } } });
  await expect(page.getByRole('alert').filter({ hasText: 'Native engine not found' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('command palette finds a device by its IPv6 address', async ({ page }) => {
  const errors = await openApp(page);
  await page.keyboard.press('Control+k');
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  const search = palette.getByRole('textbox');
  await search.fill('2001:db8::1');
  await expect(palette.getByText('Home Router')).toBeVisible();
  await expect(palette.getByText('device-2', { exact: true })).toHaveCount(0);
  await search.fill('2001:db8::1234'); // matches nothing
  await expect(palette.getByText('Home Router')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('the floating mini-HUD renders', async ({ page }) => {
  const errors = await openApp(page, { hash: '#/hud' });
  await expect(page.getByText('ORB HUD')).toBeVisible();
  expect(errors).toEqual([]);
});
