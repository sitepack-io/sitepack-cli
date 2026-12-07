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
// Cloning the skeleton would hit GitHub; the test lays out the skeleton instead.
vi.mock('../src/utils/command.js', () => ({ runCommand: vi.fn() }));
vi.mock('../src/utils/partners.js', () => ({ selectPartner: vi.fn() }));

const axios = (await import('axios')).default;
const inquirer = (await import('inquirer')).default;
const spinner = (await import('ora')).__spinner;
const { runCommand } = await import('../src/utils/command.js');
const { selectPartner } = await import('../src/utils/partners.js');

let tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'sitepack-home-'));

const initCommand = (await import('../src/commands/app-init.js')).default;
const { saveToken } = await import('../src/utils/auth.js');

const NEW_UUID = '019f7a1b-2c3d-7e4f-8a9b-0c1d2e3f4a5b';
const PARTNER_UUID = '0198aaaa-0000-7000-8000-000000000001';

describe('sitepack app:init', () => {
    let workDir;

    const runInit = async () => {
        const program = new Command();
        program.exitOverride();
        initCommand(program);
        await program.parseAsync(['node', 'sitepack', 'app:init']);
    };

    const targetDir = () => path.join(workDir, 'my-app');
    const manifestPath = () => path.join(targetDir(), 'app.json');
    const readManifest = () => fsExtra.readJsonSync(manifestPath());
    const initCalls = () => axios.mock.calls.filter(([config]) => config.url.endsWith('/api/console/apps/init'));

    /** Whether any console.log line contains the fragment. */
    const logged = (fragment) => console.log.mock.calls.some(([line]) => String(line).includes(fragment));

    /**
     * The server answers whoami with the given user and init with the given body.
     * A null user makes whoami fail, which the CLI treats as an unknown user.
     */
    const server = ({ user = { first_name: 'Ada', last_name: 'Lovelace' }, init } = {}) => {
        axios.mockImplementation(async (config) => {
            if (config.url.endsWith('/whoami')) {
                if (user === null) {
                    return Promise.reject({ response: { status: 500, data: {} } });
                }
                return { data: user };
            }
            if (config.url.endsWith('/api/console/apps/init')) {
                return { data: init ?? { status: 'success', app: { uuid: NEW_UUID, name: 'Server App' } } };
            }
            throw new Error(`Unexpected request to ${config.url}`);
        });
    };

    /** The skeleton the clone lays down, with or without a manifest. */
    const skeleton = ({ manifest = { name: 'Skeleton', version: '0.0.1' } } = {}) => {
        runCommand.mockImplementation(async (command, args) => {
            const dir = args.at(-1);
            fsExtra.ensureDirSync(path.join(dir, '.git'));
            if (manifest) {
                fsExtra.writeJsonSync(path.join(dir, 'app.json'), manifest);
            }
            return '';
        });
    };

    beforeEach(async () => {
        tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'sitepack-home-'));
        workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sitepack-work-'));

        vi.spyOn(os, 'homedir').mockReturnValue(tempHome);
        vi.spyOn(process, 'cwd').mockReturnValue(workDir);
        vi.spyOn(console, 'log').mockImplementation(() => {});

        axios.mockReset();
        inquirer.prompt.mockReset();
        runCommand.mockReset();
        selectPartner.mockReset();
        spinner.succeed.mockClear();
        spinner.fail.mockClear();

        await saveToken({ access_token: 'token-abc', expires_at: Date.now() + 60_000 });
        selectPartner.mockResolvedValue(PARTNER_UUID);
        inquirer.prompt.mockResolvedValue({ dirname: 'my-app', appName: 'My App' });
        server();
        skeleton();
    });

    afterEach(() => {
        fsExtra.removeSync(tempHome);
        fsExtra.removeSync(workDir);
    });

    it('requests a new app, clones the skeleton and fills in its manifest', async () => {
        await runInit();

        const [[config]] = initCalls();
        expect(config.method).toBe('post');
        expect(config.data).toEqual({ dirname: 'my-app', name: 'My App', partner: PARTNER_UUID });
        expect(config.headers['X-SitePack-Partner']).toBe(PARTNER_UUID);

        expect(runCommand).toHaveBeenCalledWith('git', [
            'clone',
            'https://github.com/sitepack-io/sitepack-app-skeleton.git',
            targetDir(),
        ]);
        // The clone is unlinked from the skeleton repository.
        expect(fs.existsSync(path.join(targetDir(), '.git'))).toBe(false);

        expect(readManifest()).toEqual({
            name: 'Server App',
            version: '0.0.1',
            uuid: NEW_UUID,
            author: 'Ada Lovelace',
        });
        expect(spinner.succeed).toHaveBeenCalledWith(expect.stringContaining('initialized successfully in my-app'));
        expect(logged(`Your new app UUID is: ${NEW_UUID}`)).toBe(true);
        expect(logged('cd my-app')).toBe(true);
    });

    it('uses the entered name when the server does not echo one', async () => {
        server({ init: { status: 'success', app: { uuid: NEW_UUID } } });

        await runInit();

        expect(readManifest().name).toBe('My App');
    });

    it('builds the author from whichever names the user has', async () => {
        server({ user: { last_name: 'Lovelace' } });
        await runInit();
        expect(readManifest().author).toBe('Lovelace');

        fsExtra.removeSync(targetDir());
        server({ user: { first_name: 'Ada' } });
        await runInit();
        expect(readManifest().author).toBe('Ada');
    });

    it('leaves the author out when the user has no name', async () => {
        server({ user: {} });

        await runInit();

        expect(readManifest()).not.toHaveProperty('author');
    });

    it('leaves the author out when the user is unknown', async () => {
        server({ user: null });

        await runInit();

        expect(readManifest()).not.toHaveProperty('author');
        expect(readManifest().uuid).toBe(NEW_UUID);
    });

    it('writes a manifest when the skeleton has none', async () => {
        skeleton({ manifest: null });

        await runInit();

        expect(readManifest()).toEqual({
            name: 'Server App',
            uuid: NEW_UUID,
            version: '1',
            sitepack_version: '2026.6',
            author: 'Ada Lovelace',
        });
    });

    it('writes a manifest without author when the skeleton has none and the user is unknown', async () => {
        skeleton({ manifest: null });
        server({ user: null });

        await runInit();

        expect(readManifest()).toEqual({
            name: 'Server App',
            uuid: NEW_UUID,
            version: '1',
            sitepack_version: '2026.6',
        });
    });

    it('carries on when the skeleton git directory cannot be removed', async () => {
        const realRemove = fsExtra.remove;
        vi.spyOn(fsExtra, 'remove').mockImplementation(async (target) => {
            if (target.endsWith('.git')) {
                throw new Error('EBUSY');
            }
            return realRemove(target);
        });

        await runInit();

        expect(readManifest().uuid).toBe(NEW_UUID);
        expect(spinner.fail).not.toHaveBeenCalled();
    });

    it('refuses to overwrite an existing directory', async () => {
        fsExtra.ensureDirSync(targetDir());

        await runInit();

        expect(spinner.fail).toHaveBeenCalledWith(expect.stringContaining('Directory "my-app" already exists'));
        expect(initCalls()).toHaveLength(0);
        expect(runCommand).not.toHaveBeenCalled();
    });

    it('fails when the server issues no uuid', async () => {
        server({ init: { status: 'success', app: { name: 'No uuid' } } });

        await runInit();

        expect(spinner.fail).toHaveBeenCalledWith(expect.stringContaining('No UUID received from the SitePack API.'));
        expect(runCommand).not.toHaveBeenCalled();
    });

    it('fails when the server sends no app at all', async () => {
        server({ init: { status: 'success' } });

        await runInit();

        expect(spinner.fail).toHaveBeenCalledWith(expect.stringContaining('No UUID received from the SitePack API.'));
    });

    it('shows the server message when the request is rejected', async () => {
        axios.mockImplementation(async (config) => {
            if (config.url.endsWith('/api/console/apps/init')) {
                return Promise.reject({ message: 'Request failed', response: { status: 422, data: { message: 'Directory name is taken' } } });
            }
            return { data: {} };
        });

        await runInit();

        expect(spinner.fail).toHaveBeenCalledWith(expect.stringContaining('Failed to initialize app: Directory name is taken'));
    });

    it('shows the error when the clone fails', async () => {
        runCommand.mockRejectedValue(new Error('Command failed: git clone'));

        await runInit();

        expect(spinner.fail).toHaveBeenCalledWith(expect.stringContaining('Failed to initialize app: Command failed: git clone'));
    });

    it('refuses to run when the session has expired', async () => {
        await saveToken({ access_token: 'token-abc', expires_at: Date.now() - 1 });

        await runInit();

        expect(logged('You must be logged in')).toBe(true);
        expect(selectPartner).not.toHaveBeenCalled();
        expect(axios).not.toHaveBeenCalled();
    });
});
