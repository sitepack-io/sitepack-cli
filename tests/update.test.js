import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';
import os from 'os';
import path from 'path';
import fs from 'fs';
import fsExtra from 'fs-extra';
import { createRequire } from 'module';

vi.mock('axios');

const axios = (await import('axios')).default;
const pkg = createRequire(import.meta.url)('../package.json');

// update.js resolves the config path once at import time, so point HOME at a
// temporary folder before importing it.
const tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'sitepack-home-'));
const originalHome = process.env.HOME;
process.env.HOME = tempHome;
const { checkForUpdates } = await import('../src/utils/update.js');
process.env.HOME = originalHome;

const configPath = path.join(tempHome, '.sitepackconfig');
const INTERVAL = 10 * 60 * 1000;

const [major, minor, patch] = pkg.version.split('.').map(Number);

describe('checkForUpdates', () => {
    let output;

    beforeEach(() => {
        fsExtra.removeSync(configPath);
        output = [];
        vi.spyOn(console, 'log').mockImplementation((message) => output.push(String(message)));
        axios.get.mockReset();
    });

    afterAll(() => {
        fsExtra.removeSync(tempHome);
    });

    const readConfig = () => fsExtra.readJsonSync(configPath);

    it('uses the temporary home', () => {
        expect(configPath.startsWith(tempHome)).toBe(true);
        expect(configPath).not.toBe(path.join(originalHome ?? '', '.sitepackconfig'));
    });

    it('announces a newer version and records the check without a config file', async () => {
        axios.get.mockResolvedValue({ data: { version: `${major + 1}.0.0` } });
        const before = Date.now();

        await checkForUpdates();

        expect(axios.get).toHaveBeenCalledWith('https://registry.npmjs.org/sitepack-cli/latest', { timeout: 2000 });
        expect(readConfig().last_update_check).toBeGreaterThanOrEqual(before);
        expect(fs.statSync(configPath).mode & 0o777).toBe(0o600);
        const text = output.join('\n');
        expect(text).toContain('Update available:');
        expect(text).toContain(`${major + 1}.0.0`);
        expect(text).toContain(`(current: ${pkg.version})`);
        expect(text).toContain('npm install -g sitepack-cli');
    });

    it('keeps the existing config values', async () => {
        fsExtra.writeJsonSync(configPath, { selected_partner: 'partner-1', last_update_check: Date.now() - INTERVAL - 1 });
        axios.get.mockResolvedValue({ data: { version: pkg.version } });

        await checkForUpdates();

        expect(readConfig().selected_partner).toBe('partner-1');
        expect(output).toEqual([]);
    });

    it('skips the check within ten minutes of the last one', async () => {
        fsExtra.writeJsonSync(configPath, { last_update_check: Date.now() - 1000 });

        await checkForUpdates();

        expect(axios.get).not.toHaveBeenCalled();
    });

    it('treats a broken config file as empty', async () => {
        fs.writeFileSync(configPath, '{not json');
        axios.get.mockResolvedValue({ data: {} });

        await checkForUpdates();

        expect(axios.get).toHaveBeenCalledTimes(1);
        expect(typeof readConfig().last_update_check).toBe('number');
        expect(output).toEqual([]);
    });

    it.each([
        ['a newer minor', `${major}.${minor + 1}.0`, true],
        ['a newer patch', `${major}.${minor}.${patch + 1}`, true],
        ['the same version', pkg.version, false],
        ['an older major', `${major - 1}.0.0`, false],
        ['an older major with a higher minor', `${major - 1}.${minor + 5}.0`, false],
    ])('compares against %s', async (_label, latest, announced) => {
        axios.get.mockResolvedValue({ data: { version: latest } });

        await checkForUpdates();

        expect(output.length > 0).toBe(announced);
    });

    it('stays silent when the registry cannot be reached', async () => {
        axios.get.mockRejectedValue(new Error('ENOTFOUND'));

        await expect(checkForUpdates()).resolves.toBeUndefined();
        expect(output).toEqual([]);
    });
});
