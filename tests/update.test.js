import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import os from 'os';
import path from 'path';
import fs from 'fs';
import fsExtra from 'fs-extra';
import { createRequire } from 'module';

vi.mock('axios');

const axios = (await import('axios')).default;
const pkg = createRequire(import.meta.url)('../package.json');
const { checkForUpdates, getUpdateCheckPath, isNewerVersion } = await import('../src/utils/update.js');

const INTERVAL = 10 * 60 * 1000;
const [major, minor, patch] = pkg.version.split('.').map(Number);

describe('checkForUpdates', () => {
    let tempHome;
    let statePath;
    let configPath;
    let output;

    beforeEach(() => {
        tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'sitepack-home-'));
        vi.spyOn(os, 'homedir').mockReturnValue(tempHome);
        statePath = path.join(tempHome, '.sitepack-update-check');
        configPath = path.join(tempHome, '.sitepackconfig');
        output = [];
        vi.spyOn(console, 'log').mockImplementation((message) => output.push(String(message)));
        axios.get.mockReset();
    });

    afterEach(() => {
        fsExtra.removeSync(tempHome);
    });

    const readState = () => fsExtra.readJsonSync(statePath);

    it('keeps its state in its own file in the home directory', () => {
        expect(getUpdateCheckPath()).toBe(statePath);
    });

    it('announces a newer version and records the check', async () => {
        axios.get.mockResolvedValue({ data: { version: `${major + 1}.0.0` } });
        const before = Date.now();

        await checkForUpdates();

        expect(axios.get).toHaveBeenCalledWith('https://registry.npmjs.org/sitepack-cli/latest', { timeout: 2000 });
        expect(readState().last_update_check).toBeGreaterThanOrEqual(before);
        expect(fs.statSync(statePath).mode & 0o777).toBe(0o600);
        const text = output.join('\n');
        expect(text).toContain('Update available:');
        expect(text).toContain(`${major + 1}.0.0`);
        expect(text).toContain(`(current: ${pkg.version})`);
        expect(text).toContain('npm install -g sitepack-cli');
    });

    it('never touches ~/.sitepackconfig, so it cannot overwrite a token another run saves', async () => {
        const config = '{"access_token":"fresh-token","selected_partner":"partner-1"}';
        fs.writeFileSync(configPath, config);
        axios.get.mockResolvedValue({ data: { version: pkg.version } });

        await checkForUpdates();

        expect(fs.readFileSync(configPath, 'utf8')).toBe(config);
        expect(output).toEqual([]);
    });

    it('leaves a broken ~/.sitepackconfig alone', async () => {
        fs.writeFileSync(configPath, '{not json');
        axios.get.mockResolvedValue({ data: {} });

        await checkForUpdates();

        expect(fs.readFileSync(configPath, 'utf8')).toBe('{not json');
    });

    it('skips the check within ten minutes of the last one', async () => {
        fsExtra.writeJsonSync(statePath, { last_update_check: Date.now() - 1000 });

        await checkForUpdates();

        expect(axios.get).not.toHaveBeenCalled();
    });

    it('checks again once ten minutes have passed', async () => {
        fsExtra.writeJsonSync(statePath, { last_update_check: Date.now() - INTERVAL - 1 });
        axios.get.mockResolvedValue({ data: { version: pkg.version } });

        await checkForUpdates();

        expect(axios.get).toHaveBeenCalledTimes(1);
    });

    it.each([
        ['broken JSON', '{not json'],
        ['JSON null', 'null'],
        ['a timestamp that is not a number', '{"last_update_check":"soon"}'],
    ])('checks when the state file holds %s', async (_label, content) => {
        fs.writeFileSync(statePath, content);
        axios.get.mockResolvedValue({ data: {} });

        await checkForUpdates();

        expect(axios.get).toHaveBeenCalledTimes(1);
        expect(typeof readState().last_update_check).toBe('number');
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

    it('stays silent when the state cannot be written', async () => {
        fs.mkdirSync(statePath);

        await expect(checkForUpdates()).resolves.toBeUndefined();
        expect(axios.get).not.toHaveBeenCalled();
    });
});

describe('isNewerVersion', () => {
    it.each([
        ['1.2.0', '1.2.1', true],
        ['1.2.0', '1.3.0', true],
        ['1.2.0', '2.0.0', true],
        ['1.2.0', '1.2.0', false],
        ['2.0.0', '1.9.9', false],
        ['1.2', '1.2.1', true],
        ['1.3.0-beta.1', '1.3.0', true],
        ['1.3.0', '1.3.0-beta.1', false],
        ['1.3.0-beta.1', '1.3.0-beta.2', true],
        ['1.3.0-beta.9', '1.3.0-beta.10', true],
        ['1.3.0-beta.10', '1.3.0-beta.9', false],
        ['1.3.0-rc-1', '1.3.0-rc-2', true],
        ['1.3.0-beta.1', '1.2.9', false],
    ])('%s to %s is newer: %s', (current, latest, expected) => {
        expect(isNewerVersion(current, latest)).toBe(expected);
    });
});
