import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import os from 'os';
import path from 'path';
import fs from 'fs';
import fsExtra from 'fs-extra';
import { Command } from 'commander';

vi.mock('axios');
vi.mock('inquirer', () => ({
    default: { prompt: vi.fn(), Separator: class {} },
}));
vi.mock('ora', () => {
    const spinner = {
        start: vi.fn(function () { return this; }),
        succeed: vi.fn(function () { return this; }),
        fail: vi.fn(function () { return this; }),
        text: '',
    };
    return { default: vi.fn(() => spinner), __spinner: spinner };
});
// An organization picker that returns without storing a choice.
vi.mock('../src/utils/partners.js', () => ({ ensurePartnerSelected: vi.fn(async () => null) }));

const axios = (await import('axios')).default;
const inquirer = (await import('inquirer')).default;
const spinner = (await import('ora')).__spinner;

const { ensurePartnerSelected } = await import('../src/utils/partners.js');
const appPublishCommand = (await import('../src/commands/app-publish.js')).default;
const { saveToken } = await import('../src/utils/auth.js');

const APP_UUID = '019f7a1b-2c3d-7e4f-8a9b-0c1d2e3f4a5b';

describe('sitepack app:publish without an organization', () => {
    let tempHome;
    let appDir;

    beforeEach(async () => {
        tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'sitepack-home-'));
        appDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sitepack-app-'));

        vi.spyOn(os, 'homedir').mockReturnValue(tempHome);
        vi.spyOn(process, 'cwd').mockReturnValue(appDir);
        vi.spyOn(console, 'log').mockImplementation(() => {});

        axios.mockReset();
        inquirer.prompt.mockReset();
        inquirer.prompt.mockResolvedValue({ confirmPublish: true });
        spinner.start.mockClear();

        await saveToken({ access_token: 'token-abc', expires_at: Date.now() + 60_000 });
        fsExtra.writeJsonSync(path.join(appDir, 'app.json'), { uuid: APP_UUID, name: 'Test App' });
    });

    afterEach(() => {
        fsExtra.removeSync(tempHome);
        fsExtra.removeSync(appDir);
    });

    it('stops before syncing when no organization is selected', async () => {
        const program = new Command();
        program.exitOverride();
        appPublishCommand(program);

        await program.parseAsync(['node', 'sitepack', 'app:publish']);

        expect(console.log).toHaveBeenCalledWith(expect.stringContaining('No partner organization selected'));
        expect(console.log).toHaveBeenCalledWith(expect.stringContaining('sitepack partner:change-organisation'));
        expect(spinner.start).not.toHaveBeenCalled();
        expect(axios).not.toHaveBeenCalled();
    });

    it('reports a failing organization picker instead of crashing', async () => {
        ensurePartnerSelected.mockRejectedValueOnce(new Error('Not logged in. Use "sitepack login" to log in.'));
        const program = new Command();
        program.exitOverride();
        appPublishCommand(program);

        await expect(program.parseAsync(['node', 'sitepack', 'app:publish'])).resolves.toBeDefined();

        expect(console.log).toHaveBeenCalledWith(expect.stringContaining('Error: Not logged in.'));
        expect(spinner.start).not.toHaveBeenCalled();
        expect(axios).not.toHaveBeenCalled();
    });
});
