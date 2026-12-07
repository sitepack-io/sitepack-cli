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
        stop: vi.fn(function () { return this; }),
        succeed: vi.fn(function () { return this; }),
        fail: vi.fn(function () { return this; }),
        text: '',
    };
    return { default: vi.fn(() => spinner) };
});
// whoami() itself never rejects; theme:link still guards against it.
vi.mock('../src/utils/auth.js', async (importOriginal) => ({
    ...(await importOriginal()),
    whoami: vi.fn(async () => { throw new Error('whoami unavailable'); }),
}));

const axios = (await import('axios')).default;
const themeLinkCommand = (await import('../src/commands/theme-link.js')).default;
const { saveToken, saveSelectedPartner, whoami } = await import('../src/utils/auth.js');

const NEW_UUID = '019f7a1b-2c3d-7e4f-8a9b-0c1d2e3f4a5b';
const PARTNER_UUID = '0198aaaa-0000-7000-8000-000000000001';

describe('sitepack theme:link author fallback', () => {
    let tempHome;
    let themeDir;

    beforeEach(async () => {
        tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'sitepack-home-'));
        themeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sitepack-theme-'));

        vi.spyOn(os, 'homedir').mockReturnValue(tempHome);
        vi.spyOn(process, 'cwd').mockReturnValue(themeDir);
        vi.spyOn(console, 'log').mockImplementation(() => {});

        axios.mockReset();
        axios.mockImplementation(async (config) => {
            if (config.url.endsWith('/api/console/themes/list')) {
                return { data: { status: 'success', themes: [] } };
            }
            return { data: { status: 'success', theme: { uuid: NEW_UUID } } };
        });

        await saveToken({ access_token: 'token-abc', expires_at: Date.now() + 60_000 });
        await saveSelectedPartner(PARTNER_UUID);
        fsExtra.writeJsonSync(path.join(themeDir, 'theme.json'), { uuid: '', name: 'Trailhead', author: '' });
    });

    afterEach(() => {
        fsExtra.removeSync(tempHome);
        fsExtra.removeSync(themeDir);
    });

    it('links the theme when the account lookup rejects', async () => {
        const program = new Command();
        program.exitOverride();
        themeLinkCommand(program);

        await program.parseAsync(['node', 'sitepack', 'theme:link']);

        expect(whoami).toHaveBeenCalled();
        expect(fsExtra.readJsonSync(path.join(themeDir, 'theme.json'))).toEqual({ uuid: NEW_UUID, name: 'Trailhead', author: '' });
        expect(console.log).toHaveBeenCalledWith(expect.stringContaining(`Linked . to theme ${NEW_UUID}.`));
    });
});
