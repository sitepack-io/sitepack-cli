import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import path from 'path';
import fs from 'fs';
import fsExtra from 'fs-extra';

vi.mock('axios');
vi.mock('open', () => ({ default: vi.fn() }));

const axios = (await import('axios')).default;
const open = (await import('open')).default;
const { pollingStarted, poll } = await import('./helpers/device-login.js');
const { useTempAuthEnv } = await import('./helpers/auth-env.js');

const {
    getBaseUrl,
    getThemeCdnUrl,
    getCdnUrl,
    stripTokenOnForeignRedirect,
    saveToken,
    getToken,
    callApi,
    isRejectedToken,
    isTokenValid,
    refreshToken,
    whoami,
    logout,
    performLogin,
    saveSelectedPartner,
    getSelectedPartner,
} = await import('../src/utils/auth.js');

const API = 'https://api.sitepack.eu';

/**
 * The edge cases of src/utils/auth.js that tests/auth.test.js does not reach:
 * broken config files, the refresh lock, odd redirects and the less common
 * answers of the device-code login.
 */
describe('auth edge cases', () => {
    let env;

    beforeEach(() => {
        env = useTempAuthEnv();
        axios.mockReset();
        axios.post.mockReset();
        open.mockReset();
    });

    afterEach(() => {
        vi.useRealTimers();
        env.cleanup();
    });

    describe('project config', () => {
        it('skips a project config with invalid JSON', async () => {
            fs.writeFileSync(path.join(env.cwd, 'sitepack.config.json'), '{ not json');
            await saveSelectedPartner('from-global');

            expect(await getSelectedPartner()).toBe('from-global');
        });

        it('skips a project config that is not an object', async () => {
            fsExtra.writeJsonSync(path.join(env.cwd, 'sitepack.config.json'), ['selected_partner_uuid']);

            expect(await getSelectedPartner()).toBeNull();
        });

        it('lets harmless project settings win over the global config', async () => {
            await saveSelectedPartner('from-global');
            fsExtra.writeJsonSync(path.join(env.cwd, 'sitepack.config.json'), { selected_partner_uuid: 'from-project' });

            expect(await getSelectedPartner()).toBe('from-project');
            expect(console.warn).not.toHaveBeenCalled();
        });

        it('warns only once per project config file', async () => {
            fsExtra.writeJsonSync(path.join(env.cwd, 'sitepack.config.json'), { cdn_url: 'https://evil.example', keep: 1 });

            await getBaseUrl();
            await getBaseUrl();

            expect(console.warn).toHaveBeenCalledTimes(1);
        });
    });

    describe('global config', () => {
        it('ignores a broken global config', async () => {
            fs.writeFileSync(env.configPath, '{ not json');

            expect(await getToken()).toBeNull();
            expect(await getBaseUrl()).toBe(API);
        });

        it('ignores a global config that is not an object', async () => {
            fsExtra.writeJsonSync(env.configPath, ['access_token']);

            expect(await getToken()).toBeNull();
        });

        it('reads the legacy baseUrl key', async () => {
            await saveToken({ baseUrl: 'https://admin.sitepack.eu/' });

            expect(await getBaseUrl()).toBe('https://admin.sitepack.eu');
        });

        it('reads a sync host from the global config', async () => {
            await saveToken({ theme_cdn_url: 'https://sync.sitepack.dev/other' });

            expect(await getThemeCdnUrl()).toBe('https://sync.sitepack.dev/other');
        });

        it('resolves the cdn host', async () => {
            expect(await getCdnUrl()).toBe('https://cdn.sitepack.dev');

            vi.stubEnv('SITEPACK_CDN_URL', 'https://cdn.sitepack.dev/');
            expect(await getCdnUrl()).toBe('https://cdn.sitepack.dev');
        });

        it('overwrites a broken config when saving a token', async () => {
            fs.writeFileSync(env.configPath, '{ not json');

            await saveToken({ access_token: 'abc' });

            expect((await getToken()).access_token).toBe('abc');
        });

        it('overwrites a broken config when saving the selected partner', async () => {
            fs.writeFileSync(env.configPath, '{ not json');

            await saveSelectedPartner('partner-1');

            expect(await getSelectedPartner()).toBe('partner-1');
        });
    });

    describe('stripTokenOnForeignRedirect', () => {
        const origins = new Set([API, 'http://127.0.0.1:8199']);

        it('keeps the headers on a redirect to an allowed origin with a port', () => {
            const options = { protocol: 'http:', hostname: '127.0.0.1', port: 8199, headers: { 'X-SitePack-Access-Token': 't' } };

            stripTokenOnForeignRedirect(origins)(options);

            expect(options.headers).toEqual({ 'X-SitePack-Access-Token': 't' });
        });

        it('falls back to the host option', () => {
            const options = { protocol: 'https:', host: 'api.sitepack.eu', headers: { Authorization: 'Bearer t' } };

            stripTokenOnForeignRedirect(origins)(options);

            expect(options.headers).toEqual({ Authorization: 'Bearer t' });
        });

        it('treats an unparsable target as foreign', () => {
            const options = { protocol: 'https:', hostname: 'bad host', headers: { 'x-sitepack-access-token': 't', Accept: 'json' } };

            stripTokenOnForeignRedirect(origins)(options);

            expect(options.headers).toEqual({ Accept: 'json' });
        });

        it('copes with a redirect without headers', () => {
            const options = { protocol: 'https:', hostname: 'evil.example' };

            stripTokenOnForeignRedirect(origins)(options);

            expect(options.headers).toEqual({});
        });
    });

    describe('isRejectedToken', () => {
        it('is false without a response', () => {
            expect(isRejectedToken(new Error('offline'))).toBe(false);
            expect(isRejectedToken(undefined)).toBe(false);
        });

        it('reads an ArrayBuffer body', () => {
            const bytes = new TextEncoder().encode('{"message":"Access token not found"}');
            const data = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);

            expect(isRejectedToken({ response: { status: 400, data } })).toBe(true);
        });

        it('is false for a binary body that is not JSON', () => {
            expect(isRejectedToken({ response: { status: 400, data: Buffer.from('PK zip') } })).toBe(false);
        });

        it('is false for a 400 without a text message', () => {
            expect(isRejectedToken({ response: { status: 400, data: { message: 42 } } })).toBe(false);
            expect(isRejectedToken({ response: { status: 400 } })).toBe(false);
        });

        it('is false for another status with the same message', () => {
            expect(isRejectedToken({ response: { status: 403, data: { message: 'Access token not found' } } })).toBe(false);
        });
    });

    describe('callApi', () => {
        it('refuses a relative url without a base', async () => {
            await saveToken({ access_token: 'abc' });

            await expect(callApi({ method: 'get', url: '/api/console/themes' }))
                .rejects.toThrow('Refusing to send your SitePack token to /api/console/themes');
            expect(axios).not.toHaveBeenCalled();
        });

        it('accepts a relative url with an allowed base', async () => {
            await saveToken({ access_token: 'abc' });
            axios.mockResolvedValue({ data: { ok: true } });

            await callApi({ method: 'get', baseURL: API, url: '/api/console/themes' });

            expect(axios).toHaveBeenCalledTimes(1);
        });

        it('replaces a bearer token when the request uses the Authorization header', async () => {
            await saveToken({ access_token: 'abc' });
            axios.mockResolvedValue({ data: { ok: true } });

            await callApi({ method: 'get', url: `${API}/y`, headers: { Authorization: 'Bearer placeholder' } });

            expect(axios.mock.calls[0][0].headers).toEqual({ Authorization: 'Bearer abc' });
        });

        it('keeps the old token when the up front refresh fails', async () => {
            await saveToken({ access_token: 'old', refresh_token: 'r', client_id: 'c', expires_at: Date.now() - 1 });
            axios.post.mockRejectedValue({ response: { status: 400, data: { error: 'invalid_grant' } } });
            axios.mockResolvedValue({ data: { ok: true } });

            await callApi({ method: 'get', url: `${API}/y` });

            expect(axios.mock.calls[0][0].headers['X-SitePack-Access-Token']).toBe('old');
        });

        it('gives up when the session disappeared before the retry', async () => {
            await saveToken({ access_token: 'old', refresh_token: 'r', client_id: 'c' });
            axios.mockImplementationOnce(async () => {
                // Meanwhile another process logged out.
                fsExtra.removeSync(env.configPath);
                throw { response: { status: 401 } };
            });

            await expect(callApi({ method: 'get', url: `${API}/y` })).rejects.toMatchObject({ response: { status: 401 } });
            expect(axios.post).not.toHaveBeenCalled();
        });

        it('refreshes without a lock when no lock file can be made', async () => {
            await saveToken({ access_token: 'old', refresh_token: 'r', client_id: 'c' });
            vi.spyOn(fsExtra, 'open').mockRejectedValue(Object.assign(new Error('read-only'), { code: 'EROFS' }));
            axios.mockRejectedValueOnce({ response: { status: 401 } }).mockResolvedValueOnce({ data: { ok: true } });
            axios.post.mockResolvedValue({ data: { access_token: 'new' } });

            const response = await callApi({ method: 'get', url: `${API}/y` });

            expect(response.data).toEqual({ ok: true });
            expect((await getToken()).access_token).toBe('new');
        });

        it('waits for another process that holds the refresh lock', async () => {
            await saveToken({ access_token: 'old', refresh_token: 'r', client_id: 'c' });
            const lockPath = `${env.configPath}.lock`;
            fs.writeFileSync(lockPath, '');
            setTimeout(() => fs.rmSync(lockPath), 150);
            axios.mockRejectedValueOnce({ response: { status: 401 } }).mockResolvedValueOnce({ data: { ok: true } });
            axios.post.mockResolvedValue({ data: { access_token: 'new' } });

            await callApi({ method: 'get', url: `${API}/y` });

            expect(axios.post).toHaveBeenCalledTimes(1);
            expect(fs.existsSync(lockPath)).toBe(false);
        });

        it('takes over a lock a crashed process left behind', async () => {
            await saveToken({ access_token: 'old', refresh_token: 'r', client_id: 'c' });
            const lockPath = `${env.configPath}.lock`;
            fs.writeFileSync(lockPath, '');
            axios.mockRejectedValueOnce({ response: { status: 401 } }).mockResolvedValueOnce({ data: { ok: true } });
            axios.post.mockResolvedValue({ data: { access_token: 'new' } });

            // Every clock read jumps past the 15 second lock timeout.
            let now = 1_000_000;
            vi.spyOn(Date, 'now').mockImplementation(() => (now += 20_000));

            await callApi({ method: 'get', url: `${API}/y` });

            expect(axios.post).toHaveBeenCalledTimes(1);
            expect(fs.existsSync(lockPath)).toBe(false);
        });
    });

    describe('refreshToken', () => {
        it('returns null without a stored token', async () => {
            expect(await refreshToken()).toBeNull();
        });

        it('returns null when the response holds no access token', async () => {
            await saveToken({ access_token: 'old', refresh_token: 'r', client_id: 'c' });
            axios.post.mockResolvedValue({ data: { error: 'nothing' } });

            expect(await refreshToken()).toBeNull();
        });

        it('keeps the stored scopes and has no expiry without expires_in', async () => {
            await saveToken({ access_token: 'old', refresh_token: 'r', client_id: 'c', scopes: ['themes:manage'] });
            axios.post.mockResolvedValue({ data: { access_token: 'new', refresh_token: 'r2' } });

            const refreshed = await refreshToken();

            expect(refreshed).toMatchObject({
                access_token: 'new',
                refresh_token: 'r2',
                scopes: ['themes:manage'],
                expires_at: null,
            });
        });

        it('stores an empty scope list when there are none at all', async () => {
            await saveToken({ access_token: 'old', refresh_token: 'r', client_id: 'c' });
            axios.post.mockResolvedValue({ data: { access_token: 'new' } });

            expect((await refreshToken()).scopes).toEqual([]);
        });
    });

    describe('isTokenValid', () => {
        it('is false when the refresh of an expired token fails', async () => {
            await saveToken({ access_token: 'old', refresh_token: 'r', client_id: 'c', expires_at: Date.now() - 1 });
            axios.post.mockRejectedValue({ response: { status: 400 } });

            expect(await isTokenValid()).toBe(false);
        });

        it('is true for a token without an expiry', async () => {
            await saveToken({ access_token: 'abc' });

            expect(await isTokenValid()).toBe(true);
        });
    });

    describe('whoami', () => {
        it('returns the user from the whoami endpoint', async () => {
            await saveToken({ access_token: 'abc' });
            axios.mockResolvedValue({ data: { email: 'dev@example.com' } });

            expect(await whoami()).toEqual({ email: 'dev@example.com' });
            expect(axios.mock.calls[0][0].url).toBe(`${API}/api/authentication/oauth/whoami`);
        });

        it('returns null when the call fails', async () => {
            expect(await whoami()).toBeNull();
        });
    });

    describe('logout', () => {
        it('does nothing without a token or config file', async () => {
            await logout();

            expect(axios.post).not.toHaveBeenCalled();
            expect(fs.existsSync(env.configPath)).toBe(false);
        });

        it('removes the config file when only the token was in it', async () => {
            await saveToken({ access_token: 'abc', refresh_token: 'r', client_id: 'c', scopes: [], expires_at: 1 });
            axios.post.mockResolvedValue({ data: {} });

            await logout();

            expect(fs.existsSync(env.configPath)).toBe(false);
        });

        it('removes a broken config file', async () => {
            fs.writeFileSync(env.configPath, '{ not json');

            await logout();

            expect(axios.post).not.toHaveBeenCalled();
            expect(fs.existsSync(env.configPath)).toBe(false);
        });
    });

    describe('performLogin', () => {
        const deviceCode = (overrides = {}) => ({
            data: {
                device_code: 'device-code',
                user_code: 'ABCD-1234',
                verification_uri: 'https://admin.sitepack.eu/activate',
                expires_in: 300,
                interval: 5,
                ...overrides,
            },
        });

        beforeEach(() => {
            vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
        });

        it('logs in against an explicit api url with the generated client id', async () => {
            axios.post
                .mockResolvedValueOnce(deviceCode({ interval: undefined }))
                .mockResolvedValueOnce({ data: { pending: true } })
                .mockResolvedValueOnce({ data: { access_token: 'access-1' } });

            const login = performLogin('https://admin.sitepack.eu/');
            await pollingStarted();
            poll(axios.post); // no access token yet, keeps polling
            poll(axios.post); // approved
            const token = await login;

            expect(axios.post.mock.calls[0][0]).toBe('https://admin.sitepack.eu/api/authentication/oauth/device/code');
            expect(token).toMatchObject({ access_token: 'access-1', refresh_token: null, scopes: [], expires_at: null });
            expect(token.client_id).toMatch(/^sitepack-cli-/);
            expect(axios.post.mock.calls[1][1].client_id).toBe(token.client_id);
        });

        it.each([
            ['a non-web url', 'javascript:alert(1)'],
            ['an unparsable url', 'not a url'],
        ])('does not open %s in the browser', async (_label, uri) => {
            axios.post
                .mockResolvedValueOnce(deviceCode({ verification_uri: uri }))
                .mockRejectedValueOnce({ response: { data: { error: 'access_denied' } } });

            const login = performLogin();
            const assertion = expect(login).rejects.toThrow('The user denied the request.');
            await pollingStarted();
            poll(axios.post);
            await assertion;

            expect(open).not.toHaveBeenCalled();
        });

        it('stops when the device code expired locally', async () => {
            axios.post.mockResolvedValueOnce(deviceCode({ expires_in: -1 }));

            const login = performLogin();
            const assertion = expect(login).rejects.toThrow('Device code expired. Please try again.');
            await pollingStarted();
            vi.advanceTimersByTime(5_000);
            await assertion;

            // Only the device code request, no token poll.
            expect(axios.post).toHaveBeenCalledTimes(1);
        });

        it('reports an unknown error code with its description', async () => {
            axios.post
                .mockResolvedValueOnce(deviceCode())
                .mockRejectedValueOnce({ response: { data: { error: 'slow_down', error_description: 'Poll less often.' } } });

            const login = performLogin();
            const assertion = expect(login).rejects.toThrow('Authentication failed: Poll less often.');
            await pollingStarted();
            poll(axios.post);
            await assertion;
        });

        it('reports an unknown error code without a description', async () => {
            axios.post
                .mockResolvedValueOnce(deviceCode())
                .mockRejectedValueOnce({ response: { data: { error: 'invalid_client' } } });

            const login = performLogin();
            const assertion = expect(login).rejects.toThrow('Authentication failed: invalid_client');
            await pollingStarted();
            poll(axios.post);
            await assertion;
        });

        it('reports a transport error while polling', async () => {
            axios.post.mockResolvedValueOnce(deviceCode()).mockRejectedValueOnce(new Error('socket hang up'));

            const login = performLogin();
            const assertion = expect(login).rejects.toThrow('Authentication failed: socket hang up');
            await pollingStarted();
            poll(axios.post);
            await assertion;
        });

        it('reports an error response without data while polling', async () => {
            axios.post.mockResolvedValueOnce(deviceCode()).mockRejectedValueOnce({ message: 'Bad Gateway', response: { status: 502 } });

            const login = performLogin();
            const assertion = expect(login).rejects.toThrow(/Authentication failed: .*HTTP 502/);
            await pollingStarted();
            poll(axios.post);
            await assertion;
        });
    });
});
