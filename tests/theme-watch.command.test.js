import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import os from 'os';
import path from 'path';
import fs from 'fs';
import fsExtra from 'fs-extra';
import { Command } from 'commander';

vi.mock('axios');
vi.mock('ora', () => {
    const spinner = {
        start: vi.fn(function () { return this; }),
        succeed: vi.fn(function () { return this; }),
        fail: vi.fn(function () { return this; }),
        text: '',
    };
    return { default: vi.fn(() => spinner), __spinner: spinner };
});
// The watcher itself is the CLI staying alive; the test only drives the
// initial sync, so record the handlers instead of touching the filesystem.
vi.mock('chokidar', () => {
    const watcher = { on: vi.fn(function () { return this; }), close: vi.fn() };
    return { default: { watch: vi.fn(() => watcher) }, __watcher: watcher };
});
vi.mock('../src/utils/sites.js', () => ({
    getSites: vi.fn(async () => []),
    selectSite: vi.fn(),
}));
vi.mock('../src/utils/notify.js', () => ({ notifyFailure: vi.fn() }));
// Pass-through wrapper so a single test can skip the partner prompt.
vi.mock('../src/utils/partners.js', async (importOriginal) => {
    const original = await importOriginal();
    return { ...original, ensurePartnerSelected: vi.fn(original.ensurePartnerSelected) };
});

const axios = (await import('axios')).default;
const chokidarModule = await import('chokidar');
const chokidar = chokidarModule.default;
const watcherMock = chokidarModule.__watcher;
const { notifyFailure } = await import('../src/utils/notify.js');
const { ensurePartnerSelected } = await import('../src/utils/partners.js');
const { getSites, selectSite } = await import('../src/utils/sites.js');
const oraSpinner = (await import('ora')).__spinner;

let tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'sitepack-home-'));

const themeWatchCommand = (await import('../src/commands/theme-watch.js')).default;
const { saveToken, saveSelectedPartner } = await import('../src/utils/auth.js');

const THEME_UUID = '019f6f6f-8e8a-72a3-91d4-625cf1274995';
const PARTNER_UUID = '0198aaaa-0000-7000-8000-000000000001';

// Every run registers its own SIGINT handler; a real session only ever starts
// one watcher, so the warning node raises here is an artefact of the suite.
process.setMaxListeners(0);

describe('sitepack theme:watch', () => {
    let themeDir;
    let sigintListeners;
    let queueTick;

    const runWatch = async (args = []) => {
        const program = new Command();
        program.exitOverride();
        themeWatchCommand(program);
        await program.parseAsync(['node', 'sitepack', 'theme:watch', ...args]);
    };

    const syncedUrls = () => axios.mock.calls.map(([config]) => config.url);

    /** The handler the CLI registered on the watcher for a chokidar event. */
    const watcherHandler = (event) => {
        const call = watcherMock.on.mock.calls.find(([name]) => name === event);
        if (!call) throw new Error(`The CLI never registered a "${event}" handler`);
        return call[1];
    };

    /** Whether any console.log line contains every one of the given fragments. */
    const logged = (...fragments) => console.log.mock.calls.some(
        ([line]) => fragments.every((fragment) => String(line).includes(fragment)),
    );

    /**
     * The watcher handlers do not return their promise, so wait for the work
     * they kicked off to settle before asserting on it.
     */
    const waitFor = async (predicate, timeout = 3000) => {
        const deadline = Date.now() + timeout;
        while (Date.now() < deadline) {
            if (predicate()) return;
            await new Promise((resolve) => setTimeout(resolve, 10));
        }
        throw new Error('Timed out waiting for the CLI to settle');
    };

    beforeEach(async () => {
        tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'sitepack-home-'));
        themeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sitepack-theme-'));

        vi.spyOn(os, 'homedir').mockReturnValue(tempHome);
        vi.spyOn(process, 'cwd').mockReturnValue(themeDir);
        vi.spyOn(console, 'log').mockImplementation(() => {});
        // Hold on to the queue processor instead of leaving a real interval running.
        queueTick = undefined;
        vi.spyOn(globalThis, 'setInterval').mockImplementation((callback) => {
            queueTick = callback;
            return 0;
        });
        sigintListeners = process.listeners('SIGINT');
        oraSpinner.succeed.mockClear();
        oraSpinner.fail.mockClear();
        getSites.mockReset();
        getSites.mockResolvedValue([]);
        selectSite.mockReset();

        axios.mockReset();
        axios.mockResolvedValue({ data: { status: 'ok' } });
        chokidar.watch.mockClear();
        watcherMock.on.mockClear();
        notifyFailure.mockClear();

        await saveToken({ access_token: 'token-abc', expires_at: Date.now() + 60_000 });
        await saveSelectedPartner(PARTNER_UUID);

        fsExtra.writeJsonSync(path.join(themeDir, 'theme.json'), { uuid: THEME_UUID, name: 'Test Theme' });
        fsExtra.ensureDirSync(path.join(themeDir, 'templates'));
        fs.writeFileSync(path.join(themeDir, 'templates', 'index.twig'), '<h1>{{ title }}</h1>');
    });

    afterEach(() => {
        process.listeners('SIGINT')
            .filter((listener) => !sigintListeners.includes(listener))
            .forEach((listener) => process.removeListener('SIGINT', listener));
        fsExtra.removeSync(tempHome);
        fsExtra.removeSync(themeDir);
    });

    it('syncs the theme files on start and then watches', async () => {
        await runWatch();

        const urls = syncedUrls();
        expect(urls).toContain(`https://sync.sitepack.dev/themes/${THEME_UUID}/theme.json`);
        expect(urls).toContain(`https://sync.sitepack.dev/themes/${THEME_UUID}/templates/index.twig`);
        expect(chokidar.watch).toHaveBeenCalled();
    });

    /**
     * The server only accepts theme.json at the theme root, so syncing any other
     * root file just earns a 422.
     */
    it('does not sync root files the server does not accept', async () => {
        fs.writeFileSync(path.join(themeDir, 'README.md'), '# My theme');
        fsExtra.writeJsonSync(path.join(themeDir, 'sitepack.config.json'), { base_url: 'http://core.local' });

        await runWatch();

        const urls = syncedUrls();
        expect(urls.some((url) => url.endsWith('README.md'))).toBe(false);
        expect(urls.some((url) => url.endsWith('sitepack.config.json'))).toBe(false);
        expect(urls.some((url) => url.endsWith('theme.json'))).toBe(true);
    });

    it('does not sync directories outside the theme structure', async () => {
        fsExtra.ensureDirSync(path.join(themeDir, 'scratch'));
        fs.writeFileSync(path.join(themeDir, 'scratch', 'draft.twig'), 'draft');

        await runWatch();

        expect(syncedUrls().some((url) => url.includes('scratch'))).toBe(false);
    });

    it('watches the theme directories so their files are picked up', async () => {
        await runWatch();

        const { ignored } = chokidar.watch.mock.calls[0][1];

        // Theme directories and their contents must never be ignored.
        expect(ignored(path.join(themeDir, 'templates'))).toBe(false);
        expect(ignored(path.join(themeDir, 'templates', 'index.twig'))).toBe(false);
        expect(ignored(path.join(themeDir, 'assets', 'css', 'style.css'))).toBe(false);
        // Anything under an unknown directory is not part of the theme.
        expect(ignored(path.join(themeDir, 'scratch', 'draft.twig'))).toBe(true);
    });

    it('marks the initial sync as fresh', async () => {
        await runWatch();

        const [freshCall] = axios.mock.calls[0];
        expect(freshCall.headers['X-Fresh']).toBe('true');
    });

    it('retries a failed upload once and succeeds on the second attempt', async () => {
        const templateUrl = `https://sync.sitepack.dev/themes/${THEME_UUID}/templates/index.twig`;
        let templateAttempts = 0;

        axios.mockImplementation(async (config) => {
            if (config.url === templateUrl) {
                templateAttempts += 1;
                if (templateAttempts === 1) {
                    return Promise.reject({ response: { status: 408 } });
                }
            }
            return { data: { status: 'ok' } };
        });

        await runWatch();

        // First attempt failed, retry made it through.
        expect(templateAttempts).toBe(2);
        const failed = console.log.mock.calls.some(([line]) => String(line).includes('Failed to sync templates/index.twig'));
        expect(failed).toBe(false);
        expect(logged('✓ Synced: templates/index.twig')).toBe(true);
        // A recovered upload is not worth interrupting the developer over.
        expect(notifyFailure).not.toHaveBeenCalled();
    });

    it('only mentions the retry in debug mode', async () => {
        const templateUrl = `https://sync.sitepack.dev/themes/${THEME_UUID}/templates/index.twig`;
        let templateAttempts = 0;

        axios.mockImplementation(async (config) => {
            if (config.url === templateUrl) {
                templateAttempts += 1;
                if (templateAttempts === 1) {
                    return Promise.reject({ response: { status: 408 } });
                }
            }
            return { data: { status: 'ok' } };
        });

        await runWatch();
        expect(logged('[DEBUG] Retrying templates/index.twig')).toBe(false);

        console.log.mockClear();
        templateAttempts = 0;

        await runWatch(['--debug']);
        expect(logged('[DEBUG] Retrying templates/index.twig', 'HTTP 408')).toBe(true);
    });

    it('reports the failure after the retry is exhausted', async () => {
        const templateUrl = `https://sync.sitepack.dev/themes/${THEME_UUID}/templates/index.twig`;
        let templateAttempts = 0;

        axios.mockImplementation(async (config) => {
            if (config.url === templateUrl) {
                templateAttempts += 1;
                return Promise.reject({ response: { status: 408 } });
            }
            return { data: { status: 'ok' } };
        });

        await runWatch();

        // The one upload plus one retry.
        expect(templateAttempts).toBe(2);
        const failed = console.log.mock.calls.some(([line]) =>
            String(line).includes('Failed to sync templates/index.twig') && String(line).includes('HTTP 408'));
        expect(failed).toBe(true);
    });

    /**
     * The developer is usually looking at their editor, not at the watch
     * window, so a definitive failure has to reach them.
     */
    it('alerts the developer when a file will not sync', async () => {
        const templateUrl = `https://sync.sitepack.dev/themes/${THEME_UUID}/templates/index.twig`;

        axios.mockImplementation(async (config) => {
            if (config.url === templateUrl) {
                return Promise.reject({ response: { status: 500 } });
            }
            return { data: { status: 'ok' } };
        });

        await runWatch();

        expect(notifyFailure).toHaveBeenCalledWith('SitePack sync failed', 'Failed to sync templates/index.twig');
    });

    it('keeps watching after a file fails to sync', async () => {
        fsExtra.ensureDirSync(path.join(themeDir, 'snippets'));
        fs.writeFileSync(path.join(themeDir, 'snippets', 'footer.twig'), '<footer></footer>');

        const templateUrl = `https://sync.sitepack.dev/themes/${THEME_UUID}/templates/index.twig`;
        axios.mockImplementation(async (config) => {
            if (config.url === templateUrl) {
                return Promise.reject({ response: { status: 500 } });
            }
            return { data: { status: 'ok' } };
        });

        await runWatch();

        // The failed file did not take the rest of the sync, or the watcher, with it.
        expect(syncedUrls()).toContain(`https://sync.sitepack.dev/themes/${THEME_UUID}/snippets/footer.twig`);
        expect(chokidar.watch).toHaveBeenCalled();
    });

    it('deletes a removed file from the server', async () => {
        await runWatch();
        const removed = path.join(themeDir, 'templates', 'index.twig');
        axios.mockClear();

        watcherHandler('unlink')(removed);
        await waitFor(() => logged('✓ Deleted: templates/index.twig'));

        const [config] = axios.mock.calls[0];
        expect(config.method).toBe('delete');
        expect(config.url).toBe(`https://sync.sitepack.dev/themes/${THEME_UUID}/templates/index.twig`);
        expect(config.headers['X-Theme-Uuid']).toBe(THEME_UUID);
        expect(config.headers['X-SitePack-Partner']).toBe(PARTNER_UUID);
    });

    it('retries a failed delete once and succeeds on the second attempt', async () => {
        await runWatch();
        const removed = path.join(themeDir, 'templates', 'index.twig');
        axios.mockClear();

        let attempts = 0;
        axios.mockImplementation(async () => {
            attempts += 1;
            if (attempts === 1) {
                return Promise.reject({ response: { status: 408 } });
            }
            return { data: { status: 'ok' } };
        });

        watcherHandler('unlink')(removed);
        await waitFor(() => logged('✓ Deleted: templates/index.twig'));

        expect(attempts).toBe(2);
        expect(notifyFailure).not.toHaveBeenCalled();
    });

    it('reports and alerts when a delete keeps failing', async () => {
        await runWatch();
        const removed = path.join(themeDir, 'templates', 'index.twig');
        axios.mockClear();

        let attempts = 0;
        axios.mockImplementation(async () => {
            attempts += 1;
            return Promise.reject({ response: { status: 500 } });
        });

        watcherHandler('unlink')(removed);
        await waitFor(() => logged('✗ Failed to delete templates/index.twig'));

        // The one delete plus one retry.
        expect(attempts).toBe(2);
        expect(logged('✗ Failed to delete templates/index.twig', 'HTTP 500')).toBe(true);
        expect(notifyFailure).toHaveBeenCalledWith('SitePack sync failed', 'Failed to delete templates/index.twig');
    });

    it('does not ask the server to delete files it never synced', async () => {
        await runWatch();
        axios.mockClear();

        watcherHandler('unlink')(path.join(themeDir, 'README.md'));
        watcherHandler('unlink')(path.join(themeDir, 'scratch', 'draft.twig'));
        await new Promise((resolve) => setTimeout(resolve, 50));

        expect(axios).not.toHaveBeenCalled();
    });

    it('refuses to run outside a theme directory', async () => {
        fs.rmSync(path.join(themeDir, 'theme.json'));

        await runWatch();

        expect(axios).not.toHaveBeenCalled();
        expect(chokidar.watch).not.toHaveBeenCalled();
    });

    it('refuses to run when the session has expired', async () => {
        await saveToken({ access_token: 'token-abc', expires_at: Date.now() - 1 });

        await runWatch();

        expect(axios).not.toHaveBeenCalled();
    });
    it('refuses to run when theme.json is not valid json', async () => {
        fs.writeFileSync(path.join(themeDir, 'theme.json'), '{ "uuid": broken }');

        await runWatch();

        expect(logged('Error reading theme.json')).toBe(true);
        expect(axios).not.toHaveBeenCalled();
    });

    it('refuses to run when theme.json has no uuid', async () => {
        fsExtra.writeJsonSync(path.join(themeDir, 'theme.json'), { name: 'No uuid here' });

        await runWatch();

        expect(logged('missing a "uuid"')).toBe(true);
        expect(axios).not.toHaveBeenCalled();
    });

    it('refuses to run when no partner organization is selected', async () => {
        await saveSelectedPartner(null);
        ensurePartnerSelected.mockResolvedValueOnce(undefined);

        await runWatch();

        expect(logged('No partner organization selected')).toBe(true);
        expect(axios).not.toHaveBeenCalled();
    });

    it('names the theme by its uuid when theme.json has no name', async () => {
        fsExtra.writeJsonSync(path.join(themeDir, 'theme.json'), { uuid: THEME_UUID });

        await runWatch();

        expect(logged(`Watching theme: ${THEME_UUID} (${THEME_UUID})`)).toBe(true);
    });

    it('previews the theme on the site the developer picks', async () => {
        getSites.mockResolvedValue([
            { uuid: 'site-1', name: 'Shop', domain: 'shop.example.com' },
            { uuid: 'site-2', name: 'Blog', domain: 'blog.example.com' },
        ]);
        selectSite.mockResolvedValue('site-2');

        await runWatch();

        const [config] = axios.mock.calls.find(([c]) => c.url.endsWith('/api/console/themes/watch-site'));
        expect(config.method).toBe('post');
        expect(config.data).toEqual({ theme_uuid: THEME_UUID, site_uuid: 'site-2' });
        expect(config.headers['X-SitePack-Partner']).toBe(PARTNER_UUID);
        expect(logged('Previewing on: Blog (blog.example.com)')).toBe(true);
    });

    it('keeps watching when the preview site cannot be set', async () => {
        getSites.mockResolvedValue([{ uuid: 'site-1', name: 'Shop', domain: 'shop.example.com' }]);
        selectSite.mockResolvedValue('site-1');
        axios.mockImplementation(async (config) => {
            if (config.url.endsWith('/watch-site')) {
                return Promise.reject({ response: { status: 404, data: { error: 'Site not found' } } });
            }
            return { data: { status: 'ok' } };
        });

        await runWatch();

        expect(logged('Failed to set preview site', 'Site not found')).toBe(true);
        expect(chokidar.watch).toHaveBeenCalled();
    });

    it('honours .sitepackignore', async () => {
        fs.writeFileSync(path.join(themeDir, '.sitepackignore'), 'templates/secret.twig\n');
        fs.writeFileSync(path.join(themeDir, 'templates', 'secret.twig'), 'secret');

        await runWatch();

        expect(syncedUrls().some((url) => url.includes('secret.twig'))).toBe(false);
        expect(syncedUrls().some((url) => url.includes('.sitepackignore'))).toBe(false);

        // A later change to the ignored file is not synced either.
        axios.mockClear();
        watcherHandler('add')(path.join(themeDir, 'templates', 'secret.twig'));
        vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 1000);
        await queueTick();
        expect(axios).not.toHaveBeenCalled();
    });

    it('lets chokidar skip ignored paths but keep the theme root', async () => {
        fs.writeFileSync(path.join(themeDir, '.sitepackignore'), 'templates/secret.twig\n');

        await runWatch();

        const { ignored } = chokidar.watch.mock.calls[0][1];
        expect(ignored('')).toBe(false);
        expect(ignored('.')).toBe(false);
        expect(ignored(path.join(themeDir, '.sitepackignore'))).toBe(true);
        expect(ignored(path.join(themeDir, 'node_modules'))).toBe(true);
        expect(ignored(path.join(themeDir, 'templates', 'secret.twig'))).toBe(true);
        expect(ignored(path.join(themeDir, 'README.md'))).toBe(false);
    });

    it('skips files with a type the server does not accept', async () => {
        fs.writeFileSync(path.join(themeDir, 'templates', 'notes.txt'), 'notes');

        await runWatch();

        expect(logged('! Skipping templates/notes.txt', '.txt is not supported')).toBe(true);
        expect(syncedUrls().some((url) => url.includes('notes.txt'))).toBe(false);
    });

    it('does not sync a json file with a syntax error', async () => {
        fsExtra.ensureDirSync(path.join(themeDir, 'translations'));
        fs.writeFileSync(path.join(themeDir, 'translations', 'en.json'), '{ "hello": broken }');

        await runWatch();

        expect(logged('✗ Syntax error in translations/en.json')).toBe(true);
        expect(syncedUrls().some((url) => url.includes('en.json'))).toBe(false);
    });

    it('shows the server feedback and warnings for a synced file', async () => {
        axios.mockImplementation(async (config) => {
            if (config.url.endsWith('templates/index.twig')) {
                return { data: { message: 'Compiled', warnings: ['Use a label for this input'] } };
            }
            return { data: { status: 'ok' } };
        });

        await runWatch();

        expect(logged('✓ Synced: templates/index.twig (Compiled)')).toBe(true);
        expect(logged('! templates/index.twig: Use a label for this input')).toBe(true);
        expect(logged('✓ Synced: theme.json')).toBe(true);
        expect(logged('✓ Synced: theme.json (')).toBe(false);
    });

    it('prints the server responses in debug mode', async () => {
        axios.mockResolvedValue({ data: { status: 'ok', detail: 'debug-marker' } });

        await runWatch(['--debug']);

        expect(logged('[DEBUG] Initial sync response:')).toBe(true);
        expect(logged('[DEBUG] Response for templates/index.twig:')).toBe(true);
        expect(logged('debug-marker')).toBe(true);
    });

    it('prints the upload error response in debug mode', async () => {
        axios.mockImplementation(async (config) => {
            if (config.url.endsWith('templates/index.twig')) {
                return Promise.reject({ response: { status: 500, data: { error: 'Template crashed' } } });
            }
            return { data: { status: 'ok' } };
        });

        await runWatch(['--debug']);

        expect(logged('[DEBUG] Error response for templates/index.twig:')).toBe(true);
        expect(logged('Template crashed')).toBe(true);
    });

    it('has no upload error response to print when the request never reached the server', async () => {
        axios.mockImplementation(async (config) => {
            if (config.url.endsWith('templates/index.twig')) {
                return Promise.reject(new Error('socket hang up'));
            }
            return { data: { status: 'ok' } };
        });

        await runWatch(['--debug']);

        expect(logged('✗ Failed to sync templates/index.twig', 'socket hang up')).toBe(true);
        expect(logged('[DEBUG] Error response for templates/index.twig')).toBe(false);
    });

    it('explains a delete in debug mode', async () => {
        await runWatch(['--debug']);
        axios.mockClear();

        let attempts = 0;
        axios.mockImplementation(async () => {
            attempts += 1;
            if (attempts === 1) {
                return Promise.reject({ response: { status: 408 } });
            }
            return { data: { status: 'ok' } };
        });

        watcherHandler('unlink')(path.join(themeDir, 'templates', 'index.twig'));
        await waitFor(() => logged('✓ Deleted: templates/index.twig'));

        expect(logged('[DEBUG] Retrying delete of templates/index.twig', 'HTTP 408')).toBe(true);
        expect(logged('[DEBUG] Response for deleting templates/index.twig:')).toBe(true);
    });

    it('prints the delete error response in debug mode', async () => {
        await runWatch(['--debug']);
        axios.mockReset();
        axios.mockRejectedValue({ response: { status: 500, data: { error: 'Delete crashed' } } });

        watcherHandler('unlink')(path.join(themeDir, 'templates', 'index.twig'));
        await waitFor(() => logged('✗ Failed to delete templates/index.twig'));

        expect(logged('[DEBUG] Error response for deleting templates/index.twig:')).toBe(true);
        expect(logged('Delete crashed')).toBe(true);
    });

    it('has no delete error response to print when the request never reached the server', async () => {
        await runWatch(['--debug']);
        axios.mockReset();
        axios.mockRejectedValue(new Error('socket hang up'));

        watcherHandler('unlink')(path.join(themeDir, 'templates', 'index.twig'));
        await waitFor(() => logged('✗ Failed to delete templates/index.twig'));

        expect(logged('[DEBUG] Error response for deleting')).toBe(false);
    });

    it('deletes theme.json from the server but never ignored files', async () => {
        await runWatch();
        axios.mockClear();

        watcherHandler('unlink')(path.join(themeDir, 'node_modules', 'pkg', 'index.js'));
        watcherHandler('unlink')(path.join(themeDir, 'theme.json'));
        await waitFor(() => logged('✓ Deleted: theme.json'));

        expect(syncedUrls()).toEqual([`https://sync.sitepack.dev/themes/${THEME_UUID}/theme.json`]);
    });

    describe('when the initial sync fails', () => {
        const failFresh = (error) => {
            axios.mockImplementation(async (config) => {
                if (config.headers?.['X-Fresh']) {
                    return Promise.reject(error);
                }
                return { data: { status: 'ok' } };
            });
        };

        it('shows the server message and keeps watching', async () => {
            failFresh({ message: 'Request failed', response: { status: 500, data: { message: 'Theme is locked' } } });

            await runWatch();

            expect(oraSpinner.fail).toHaveBeenCalledWith(expect.stringContaining('Initial sync failed: Theme is locked'));
            expect(logged('[DEBUG] Initial sync error response:')).toBe(false);
            expect(chokidar.watch).toHaveBeenCalled();
        });

        it('falls back to the server error field and prints it in debug mode', async () => {
            failFresh({ message: 'Request failed', response: { status: 500, data: { error: 'Theme not found' } } });

            await runWatch(['--debug']);

            expect(oraSpinner.fail).toHaveBeenCalledWith(expect.stringContaining('Initial sync failed: Theme not found'));
            expect(logged('[DEBUG] Initial sync error response:')).toBe(true);
        });

        it('shows a plain text server response as is', async () => {
            failFresh({ message: 'Request failed', response: { status: 500, data: 'Maintenance' } });

            await runWatch();

            expect(oraSpinner.fail).toHaveBeenCalledWith(expect.stringContaining('Initial sync failed: Maintenance'));
        });

        it('falls back to the error message when the server says nothing useful', async () => {
            failFresh({ message: 'Request failed with status code 500', response: { status: 500, data: { status: 'error' } } });

            await runWatch();

            expect(oraSpinner.fail).toHaveBeenCalledWith(expect.stringContaining('Initial sync failed: Request failed with status code 500'));
        });

        it('falls back to the error message when the server was never reached', async () => {
            failFresh(new Error('getaddrinfo ENOTFOUND'));

            await runWatch(['--debug']);

            expect(oraSpinner.fail).toHaveBeenCalledWith(expect.stringContaining('Initial sync failed: getaddrinfo ENOTFOUND'));
            expect(logged('[DEBUG] Initial sync error response:')).toBe(false);
        });
    });

    describe('the change queue', () => {
        const indexTwig = () => path.join(themeDir, 'templates', 'index.twig');

        it('syncs an added or changed file once it has settled', async () => {
            await runWatch();
            axios.mockClear();

            // Nothing queued yet.
            await queueTick();
            expect(axios).not.toHaveBeenCalled();

            watcherHandler('change')(indexTwig());
            await queueTick();
            // Still within the debounce window.
            expect(axios).not.toHaveBeenCalled();

            const now = Date.now();
            vi.spyOn(Date, 'now').mockReturnValue(now + 1000);
            await queueTick();
            expect(syncedUrls()).toEqual([`https://sync.sitepack.dev/themes/${THEME_UUID}/templates/index.twig`]);

            // A processed entry leaves the queue.
            axios.mockClear();
            await queueTick();
            expect(axios).not.toHaveBeenCalled();
        });

        it('does not sync a queued file that was removed before it settled', async () => {
            await runWatch();
            axios.mockClear();

            const added = path.join(themeDir, 'templates', 'gone.twig');
            watcherHandler('add')(added);
            vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 1000);
            await queueTick();

            expect(axios).not.toHaveBeenCalled();
        });

        it('does not sync files outside the theme structure', async () => {
            fs.writeFileSync(path.join(themeDir, 'README.md'), '# My theme');
            await runWatch();
            axios.mockClear();

            watcherHandler('add')(path.join(themeDir, 'README.md'));
            vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 1000);
            await queueTick();

            expect(axios).not.toHaveBeenCalled();
        });

        it('drops a queued file that is deleted', async () => {
            await runWatch();
            axios.mockClear();

            watcherHandler('change')(indexTwig());
            watcherHandler('unlink')(indexTwig());
            await waitFor(() => logged('✓ Deleted: templates/index.twig'));
            axios.mockClear();

            vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 1000);
            await queueTick();
            expect(axios).not.toHaveBeenCalled();
        });
    });

    it('stops the watcher on Ctrl+C', async () => {
        await runWatch();
        const exit = vi.spyOn(process, 'exit').mockImplementation(() => {});
        watcherMock.close.mockClear();

        const [handler] = process.listeners('SIGINT').filter((listener) => !sigintListeners.includes(listener));
        handler();

        expect(watcherMock.close).toHaveBeenCalled();
        expect(logged('Stopping watch...')).toBe(true);
        expect(exit).toHaveBeenCalled();
    });
});
