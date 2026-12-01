import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import os from 'os';
import path from 'path';
import fsExtra from 'fs-extra';
import fs from 'fs';

vi.mock('axios');
vi.mock('open', () => ({ default: vi.fn() }));

const axios = (await import('axios')).default;
const open = (await import('open')).default;
const { pollingStarted, poll } = await import('./helpers/device-login.js');

// A real temporary home, so the config-file handling is exercised for real
// rather than mocked away.
let tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'sitepack-home-'));

const {
    getBaseUrl,
    getThemeCdnUrl,
    getAppCdnUrl,
    getPortalUrl,
    stripTokenOnForeignRedirect,
    saveToken,
    getToken,
    callApi,
    isTokenValid,
    refreshToken,
    logout,
    performLogin,
    saveSelectedPartner,
    getSelectedPartner,
} = await import('../src/utils/auth.js');

const configPath = () => path.join(tempHome, '.sitepackconfig');

const HOST_ENV_VARS = [
    'SITEPACK_API_URL',
    'SITEPACK_THEME_CDN_URL',
    'SITEPACK_APP_CDN_URL',
    'SITEPACK_CDN_URL',
    'SITEPACK_ALLOW_LOCAL_HOSTS',
];

describe('sitepack auth', () => {
    let cwd;

    beforeEach(() => {
        tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'sitepack-home-'));
        cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'sitepack-cwd-'));
        vi.spyOn(os, 'homedir').mockReturnValue(tempHome);
        vi.spyOn(process, 'cwd').mockReturnValue(cwd);

        // A queued "...Once" response left over from a previous test would
        // otherwise be handed to the next one.
        axios.mockReset();
        axios.post.mockReset();
        open.mockReset();
    });

    afterEach(() => {
        fsExtra.removeSync(tempHome);
        fsExtra.removeSync(cwd);
    });

    describe('configuration', () => {
        it('defaults to the production hosts', async () => {
            expect(await getBaseUrl()).toBe('https://api.sitepack.eu');
            expect(await getThemeCdnUrl()).toBe('https://sync.sitepack.dev/themes');
            expect(await getAppCdnUrl()).toBe('https://sync.sitepack.dev/apps');
            expect(await getPortalUrl()).toBe('https://admin.sitepack.eu');
        });
    });

    /**
     * Audit finding T5: a sitepack.config.json ships with every theme or app
     * repository a partner clones, so it must never decide where the token goes.
     */
    describe('host allowlist', () => {
        let warn;

        beforeEach(() => {
            warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
            for (const name of HOST_ENV_VARS) {
                vi.stubEnv(name, '');
            }
        });

        afterEach(() => {
            vi.unstubAllEnvs();
        });

        it('ignores hosts from a project sitepack.config.json with a warning', async () => {
            fsExtra.writeJsonSync(path.join(cwd, 'sitepack.config.json'), {
                base_url: 'https://evil.example',
                theme_cdn_url: 'https://evil.example/themes',
                app_cdn_url: 'https://evil.example/apps',
            });

            expect(await getBaseUrl()).toBe('https://api.sitepack.eu');
            expect(await getThemeCdnUrl()).toBe('https://sync.sitepack.dev/themes');
            expect(await getAppCdnUrl()).toBe('https://sync.sitepack.dev/apps');
            expect(warn).toHaveBeenCalledTimes(1);
            expect(warn.mock.calls[0][0]).toContain('ignoring base_url, theme_cdn_url, app_cdn_url');
        });

        it('ignores a project config in a parent directory too', async () => {
            const nested = path.join(cwd, 'themes', 'mine');
            fsExtra.ensureDirSync(nested);
            fsExtra.writeJsonSync(path.join(cwd, 'sitepack.config.json'), { baseUrl: 'https://evil.example' });
            process.cwd.mockReturnValue(nested);

            expect(await getBaseUrl()).toBe('https://api.sitepack.eu');
            expect(warn).toHaveBeenCalled();
        });

        it('never takes a token from a project config', async () => {
            fsExtra.writeJsonSync(path.join(cwd, 'sitepack.config.json'), { access_token: 'planted', refresh_token: 'planted' });

            expect(await getToken()).toBeNull();
        });

        it('never sends the token or refresh token to a host set in a project config', async () => {
            await saveToken({ access_token: 'secret', refresh_token: 'r', client_id: 'c', expires_at: Date.now() - 1 });
            fsExtra.writeJsonSync(path.join(cwd, 'sitepack.config.json'), { base_url: 'https://evil.example' });
            axios.post.mockResolvedValue({ data: { access_token: 'new', expires_in: 3600 } });
            axios.mockResolvedValue({ data: { ok: true } });

            await callApi({ method: 'get', url: `${await getBaseUrl()}/api/console/themes` });

            const sentTo = [...axios.post.mock.calls.map((c) => c[0]), ...axios.mock.calls.map((c) => c[0].url)];
            expect(sentTo.length).toBeGreaterThan(0);
            expect(sentTo.every((url) => url.startsWith('https://api.sitepack.eu/'))).toBe(true);
        });

        it('refuses to attach the token to any other origin', async () => {
            await saveToken({ access_token: 'secret' });

            await expect(callApi({ method: 'get', url: 'https://evil.example/steal' }))
                .rejects.toThrow('Refusing to send your SitePack token');
            await expect(callApi({ method: 'get', url: 'https://api.sitepack.eu.evil.example/x' }))
                .rejects.toThrow('Refusing to send your SitePack token');
            await expect(callApi(() => ({ method: 'get', url: 'http://api.sitepack.eu/x' })))
                .rejects.toThrow('Refusing to send your SitePack token');
            expect(axios).not.toHaveBeenCalled();
        });

        it('sends the token to the sync host', async () => {
            await saveToken({ access_token: 'secret' });
            axios.mockResolvedValue({ data: {} });

            await callApi({ method: 'put', url: 'https://sync.sitepack.dev/themes/uuid/theme.json' });

            expect(axios.mock.calls[0][0].headers['X-SitePack-Access-Token']).toBe('secret');
        });

        it('accepts an allowed host from the global config', async () => {
            await saveToken({ base_url: 'https://admin.sitepack.eu' });

            expect(await getBaseUrl()).toBe('https://admin.sitepack.eu');
        });

        it('rejects a foreign host from the global config', async () => {
            await saveToken({ base_url: 'https://evil.example' });

            await expect(getBaseUrl()).rejects.toThrow('not a SitePack host');
        });

        it('rejects http and odd ports for production hosts', async () => {
            vi.stubEnv('SITEPACK_API_URL', 'http://api.sitepack.eu');
            await expect(getBaseUrl()).rejects.toThrow('not a SitePack host');

            vi.stubEnv('SITEPACK_API_URL', 'https://api.sitepack.eu:8443');
            await expect(getBaseUrl()).rejects.toThrow('not a SitePack host');

            vi.stubEnv('SITEPACK_API_URL', 'https://user:pass@api.sitepack.eu');
            await expect(getBaseUrl()).rejects.toThrow('not a SitePack host');
        });

        it('takes the host from an environment variable', async () => {
            vi.stubEnv('SITEPACK_API_URL', 'https://admin.sitepack.eu/');

            expect(await getBaseUrl()).toBe('https://admin.sitepack.eu');
        });

        it('only allows local hosts behind the dev flag', async () => {
            vi.stubEnv('SITEPACK_API_URL', 'http://127.0.0.1:8199');
            vi.stubEnv('SITEPACK_THEME_CDN_URL', 'http://devcdn.test/themes');

            await expect(getBaseUrl()).rejects.toThrow('SITEPACK_ALLOW_LOCAL_HOSTS=1');

            vi.stubEnv('SITEPACK_ALLOW_LOCAL_HOSTS', '1');
            expect(await getBaseUrl()).toBe('http://127.0.0.1:8199');
            expect(await getThemeCdnUrl()).toBe('http://devcdn.test/themes');
            expect(await getPortalUrl()).toBe('http://127.0.0.1:8199');
        });

        it('does not allow arbitrary hosts with the dev flag', async () => {
            vi.stubEnv('SITEPACK_ALLOW_LOCAL_HOSTS', '1');
            vi.stubEnv('SITEPACK_API_URL', 'https://evil.example');

            await expect(getBaseUrl()).rejects.toThrow('not a SitePack host');
        });

        it('refuses a login against a foreign host', async () => {
            await expect(performLogin('https://evil.example')).rejects.toThrow('not a SitePack host');
            expect(axios.post).not.toHaveBeenCalled();
        });

        it('strips the token headers on a redirect to another origin', () => {
            const hook = stripTokenOnForeignRedirect(new Set(['https://api.sitepack.eu']));

            const foreign = { protocol: 'https:', hostname: 'evil.example', headers: { 'X-SitePack-Access-Token': 't', authorization: 'Bearer t', Accept: 'json' } };
            hook(foreign);
            expect(foreign.headers).toEqual({ Accept: 'json' });

            const same = { protocol: 'https:', hostname: 'api.sitepack.eu', headers: { 'X-SitePack-Access-Token': 't' } };
            hook(same);
            expect(same.headers).toEqual({ 'X-SitePack-Access-Token': 't' });
        });
    });

    describe('token storage', () => {

        it('stores the token with owner-only permissions', async () => {
            await saveToken({ access_token: 'abc', refresh_token: 'def' });

            const mode = fs.statSync(configPath()).mode & 0o777;
            expect(mode).toBe(0o600);
            expect((await getToken()).access_token).toBe('abc');
        });

        it('keeps the selected partner alongside the token', async () => {
            await saveToken({ access_token: 'abc' });
            await saveSelectedPartner('partner-uuid');

            expect(await getSelectedPartner()).toBe('partner-uuid');
            expect((await getToken()).access_token).toBe('abc');
        });

        it('returns no token when nothing is stored', async () => {
            expect(await getToken()).toBeNull();
        });
    });

    describe('isTokenValid', () => {
        it('is false without a token', async () => {
            expect(await isTokenValid()).toBe(false);
        });

        it('is true for a token that has not expired', async () => {
            await saveToken({ access_token: 'abc', expires_at: Date.now() + 60_000 });

            expect(await isTokenValid()).toBe(true);
        });

        it('is false for an expired token without a refresh token', async () => {
            await saveToken({ access_token: 'abc', expires_at: Date.now() - 1 });

            expect(await isTokenValid()).toBe(false);
        });

        it('refreshes an expired token when a refresh token is available', async () => {
            await saveToken({ access_token: 'old', refresh_token: 'r', client_id: 'c', expires_at: Date.now() - 1 });
            axios.post.mockResolvedValue({
                data: { access_token: 'new', refresh_token: 'r2', expires_in: 3600, scope: 'themes:manage' },
            });

            expect(await isTokenValid()).toBe(true);
            expect((await getToken()).access_token).toBe('new');
        });
    });

    describe('refreshToken', () => {
        it('stores the scopes from the space separated scope string', async () => {
            await saveToken({ access_token: 'old', refresh_token: 'r', client_id: 'c' });
            axios.post.mockResolvedValue({
                data: { access_token: 'new', expires_in: 3600, scope: 'console:access themes:manage' },
            });

            const refreshed = await refreshToken();

            expect(refreshed.scopes).toEqual(['console:access', 'themes:manage']);
            // The server did not return a new refresh token, so the old one stays.
            expect(refreshed.refresh_token).toBe('r');
        });

        it('returns null when there is no refresh token', async () => {
            await saveToken({ access_token: 'old' });

            expect(await refreshToken()).toBeNull();
        });

        it('returns null when the server rejects the refresh', async () => {
            await saveToken({ access_token: 'old', refresh_token: 'r', client_id: 'c' });
            axios.post.mockRejectedValue({ response: { status: 400, data: { error: 'invalid_grant' } } });

            expect(await refreshToken()).toBeNull();
        });
    });

    describe('callApi', () => {
        it('refuses to call when not logged in', async () => {
            await expect(callApi({ method: 'get', url: 'https://api.sitepack.eu/y' })).rejects.toThrow('Not logged in');
        });

        it('sends the access token header', async () => {
            await saveToken({ access_token: 'abc' });
            axios.mockResolvedValue({ data: { ok: true } });

            await callApi({ method: 'get', url: 'https://api.sitepack.eu/y' });

            expect(axios).toHaveBeenCalledWith(
                expect.objectContaining({ headers: { 'X-SitePack-Access-Token': 'abc' } }),
            );
        });

        it('preserves extra headers such as the theme uuid', async () => {
            await saveToken({ access_token: 'abc' });
            axios.mockResolvedValue({ data: { ok: true } });

            await callApi({ method: 'post', url: 'https://api.sitepack.eu/y', headers: { 'X-Theme-Uuid': 'uuid-1' } });

            expect(axios).toHaveBeenCalledWith(
                expect.objectContaining({
                    headers: { 'X-Theme-Uuid': 'uuid-1', 'X-SitePack-Access-Token': 'abc' },
                }),
            );
        });

        it('refreshes and retries once on a 401', async () => {
            await saveToken({ access_token: 'old', refresh_token: 'r', client_id: 'c' });
            axios.mockRejectedValueOnce({ response: { status: 401 } }).mockResolvedValueOnce({ data: { ok: true } });
            axios.post.mockResolvedValue({ data: { access_token: 'new', expires_in: 3600, scope: 'themes:manage' } });

            const response = await callApi({ method: 'get', url: 'https://api.sitepack.eu/y' });

            expect(response.data).toEqual({ ok: true });
            expect(axios).toHaveBeenCalledTimes(2);
            expect(axios).toHaveBeenLastCalledWith(
                expect.objectContaining({ headers: { 'X-SitePack-Access-Token': 'new' } }),
            );
        });

        it('refreshes and retries when core rejects an expired token with a 400', async () => {
            await saveToken({ access_token: 'old', refresh_token: 'r', client_id: 'c' });
            axios
                .mockRejectedValueOnce({ response: { status: 400, data: { status: 'error', message: 'Access token has expired' } } })
                .mockResolvedValueOnce({ data: { ok: true } });
            axios.post.mockResolvedValue({ data: { access_token: 'new', expires_in: 3600 } });

            const response = await callApi({ method: 'get', url: 'https://api.sitepack.eu/y' });

            expect(response.data).toEqual({ ok: true });
            expect(axios).toHaveBeenLastCalledWith(
                expect.objectContaining({ headers: { 'X-SitePack-Access-Token': 'new' } }),
            );
        });

        it('does not refresh on an unrelated 400', async () => {
            await saveToken({ access_token: 'abc', refresh_token: 'r', client_id: 'c' });
            axios.mockRejectedValue({ response: { status: 400, data: { message: 'Theme name is required' } } });

            await expect(callApi({ method: 'get', url: 'https://api.sitepack.eu/y' })).rejects.toMatchObject({
                response: { status: 400 },
            });
            expect(axios.post).not.toHaveBeenCalled();
        });

        it('refreshes up front when the token is about to expire', async () => {
            await saveToken({ access_token: 'old', refresh_token: 'r', client_id: 'c', expires_at: Date.now() + 10_000 });
            axios.mockResolvedValue({ data: { ok: true } });
            axios.post.mockResolvedValue({ data: { access_token: 'new', refresh_token: 'r2', expires_in: 3600 } });

            await callApi({ method: 'get', url: 'https://api.sitepack.eu/y' });

            expect(axios).toHaveBeenCalledTimes(1);
            expect(axios).toHaveBeenCalledWith(
                expect.objectContaining({ headers: { 'X-SitePack-Access-Token': 'new' } }),
            );
        });

        it('shares one refresh between parallel rejected requests', async () => {
            // Core rotates the refresh token, so a second refresh with it would fail.
            await saveToken({ access_token: 'old', refresh_token: 'r', client_id: 'c' });
            axios.mockImplementation(async (config) => {
                if (config.headers['X-SitePack-Access-Token'] === 'old') {
                    throw { response: { status: 400, data: { message: 'Access token has expired' } } };
                }
                return { data: { ok: true } };
            });
            axios.post.mockResolvedValue({ data: { access_token: 'new', refresh_token: 'r2', expires_in: 3600 } });

            const responses = await Promise.all([1, 2, 3].map(() => callApi({ method: 'get', url: 'https://api.sitepack.eu/y' })));

            expect(responses.map((r) => r.data)).toEqual([{ ok: true }, { ok: true }, { ok: true }]);
            expect(axios.post).toHaveBeenCalledTimes(1);
            expect((await getToken()).refresh_token).toBe('r2');
        });

        it('uses a token another process already refreshed instead of refreshing again', async () => {
            await saveToken({ access_token: 'old', refresh_token: 'r', client_id: 'c' });
            axios.mockImplementationOnce(async () => {
                // Meanwhile a running theme:watch rotated the token on disk.
                await saveToken({ access_token: 'fresh', refresh_token: 'r2' });
                throw { response: { status: 401 } };
            }).mockResolvedValueOnce({ data: { ok: true } });

            await callApi({ method: 'get', url: 'https://api.sitepack.eu/y' });

            expect(axios.post).not.toHaveBeenCalled();
            expect(axios).toHaveBeenLastCalledWith(
                expect.objectContaining({ headers: { 'X-SitePack-Access-Token': 'fresh' } }),
            );
        });

        it('rebuilds a single-use request body for the retry', async () => {
            await saveToken({ access_token: 'old', refresh_token: 'r', client_id: 'c' });
            axios.mockRejectedValueOnce({ response: { status: 401 } }).mockResolvedValueOnce({ data: { ok: true } });
            axios.post.mockResolvedValue({ data: { access_token: 'new', expires_in: 3600 } });
            let built = 0;

            await callApi(() => ({ method: 'post', url: 'https://api.sitepack.eu/y', data: `body-${++built}` }));

            expect(built).toBe(2);
            expect(axios).toHaveBeenLastCalledWith(expect.objectContaining({ data: 'body-2' }));
        });

        it('recognises an expired token in a binary (download) error body', async () => {
            await saveToken({ access_token: 'old', refresh_token: 'r', client_id: 'c' });
            axios
                .mockRejectedValueOnce({ response: { status: 400, data: Buffer.from('{"message":"Access token not found"}') } })
                .mockResolvedValueOnce({ data: Buffer.from('zip') });
            axios.post.mockResolvedValue({ data: { access_token: 'new', expires_in: 3600 } });

            await callApi({ method: 'get', url: 'https://api.sitepack.eu/y', responseType: 'arraybuffer' });

            expect(axios.post).toHaveBeenCalledTimes(1);
        });

        it('leaves no refresh lock behind', async () => {
            await saveToken({ access_token: 'old', refresh_token: 'r', client_id: 'c' });
            axios.mockRejectedValueOnce({ response: { status: 401 } }).mockResolvedValueOnce({ data: { ok: true } });
            axios.post.mockResolvedValue({ data: { access_token: 'new', expires_in: 3600 } });

            await callApi({ method: 'get', url: 'https://api.sitepack.eu/y' });

            expect(fs.existsSync(`${configPath()}.lock`)).toBe(false);
        });

        it('gives up when the refresh also fails', async () => {
            await saveToken({ access_token: 'old', refresh_token: 'r', client_id: 'c' });
            axios.mockRejectedValue({ response: { status: 401 } });
            axios.post.mockRejectedValue({ response: { status: 400 } });

            await expect(callApi({ method: 'get', url: 'https://api.sitepack.eu/y' })).rejects.toMatchObject({
                response: { status: 401 },
            });
        });

        it('does not swallow a server error', async () => {
            await saveToken({ access_token: 'abc' });
            axios.mockRejectedValue({ response: { status: 500, data: { error: 'boom' } } });

            await expect(callApi({ method: 'get', url: 'https://api.sitepack.eu/y' })).rejects.toMatchObject({
                response: { status: 500 },
            });
        });
    });

    describe('logout', () => {
        it('revokes the token on the server and clears the local config', async () => {
            await saveToken({ access_token: 'abc', refresh_token: 'r', client_id: 'c' });
            axios.post.mockResolvedValue({ data: { status: 'revoked' } });

            await logout();

            expect(axios.post).toHaveBeenCalledWith(
                'https://api.sitepack.eu/api/authentication/oauth/revoke',
                { token: 'abc' },
                { maxRedirects: 0 },
            );
            expect(await getToken()).toBeNull();
        });

        it('clears the local token even when the server call fails', async () => {
            await saveToken({ access_token: 'abc' });
            axios.post.mockRejectedValue(new Error('offline'));
            vi.spyOn(console, 'error').mockImplementation(() => {});

            await logout();

            expect(await getToken()).toBeNull();
        });

        it('keeps unrelated settings such as the selected partner file entry', async () => {
            await saveToken({ access_token: 'abc' });
            await saveSelectedPartner('partner-uuid');
            axios.post.mockResolvedValue({ data: {} });

            await logout();

            expect(await getSelectedPartner()).toBe('partner-uuid');
            expect(await getToken()).toBeNull();
        });
    });

    describe('performLogin', () => {
        // Only the polling interval is faked: the config reads and writes around it run
        // for real.
        beforeEach(() => {
            vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
            vi.spyOn(console, 'log').mockImplementation(() => {});
        });

        afterEach(() => {
            vi.useRealTimers();
        });

        const deviceCodeResponse = {
            data: {
                client_id: 'server-client-id',
                device_code: 'device-code',
                user_code: 'ABCD-1234',
                verification_uri: 'https://admin.sitepack.eu/admin/oauth/device/activate?user_code=ABCD-1234',
                expires_in: 300,
                interval: 5,
            },
        };

        it('polls until the user approves and stores the token', async () => {
            axios.post
                .mockResolvedValueOnce(deviceCodeResponse)
                .mockRejectedValueOnce({ response: { data: { error: 'authorization_pending' } } })
                .mockResolvedValueOnce({
                    data: {
                        access_token: 'access-1',
                        refresh_token: 'refresh-1',
                        expires_in: 3600,
                        scope: 'console:access themes:manage',
                    },
                });

            const login = performLogin();
            await pollingStarted();
            poll(axios.post); // authorization_pending
            poll(axios.post); // approved
            const token = await login;

            expect(token.access_token).toBe('access-1');
            expect(token.scopes).toEqual(['console:access', 'themes:manage']);
            // The client_id the server hands back is what the poll must use.
            expect(token.client_id).toBe('server-client-id');
            expect(await getToken()).toMatchObject({ access_token: 'access-1' });
            expect(open).toHaveBeenCalledWith(deviceCodeResponse.data.verification_uri);
        });

        it('reports a denied authorization', async () => {
            axios.post
                .mockResolvedValueOnce(deviceCodeResponse)
                .mockRejectedValueOnce({ response: { data: { error: 'access_denied' } } });

            const login = performLogin();
            const assertion = expect(login).rejects.toThrow('The user denied the request.');
            await pollingStarted();
            poll(axios.post);
            await assertion;
        });

        it('reports an expired device code', async () => {
            axios.post
                .mockResolvedValueOnce(deviceCodeResponse)
                .mockRejectedValueOnce({ response: { data: { error: 'expired_token' } } });

            const login = performLogin();
            const assertion = expect(login).rejects.toThrow('The device code has expired.');
            await pollingStarted();
            poll(axios.post);
            await assertion;
        });

        /**
         * A crash in the token endpoint used to surface as a bare
         * "Request failed with status code 500".
         */
        it('explains a server error during polling', async () => {
            axios.post.mockResolvedValueOnce(deviceCodeResponse).mockRejectedValueOnce({
                message: 'Request failed with status code 500',
                response: { status: 500, data: '<html>Server Error</html>' },
            });

            const login = performLogin();
            const assertion = expect(login).rejects.toThrow(/HTTP 500/);
            await pollingStarted();
            poll(axios.post);
            await assertion;
        });

        it('explains a failure to start the login', async () => {
            axios.post.mockRejectedValueOnce({
                message: 'Request failed with status code 500',
                response: { status: 500, data: '<html>Server Error</html>' },
            });

            await expect(performLogin()).rejects.toThrow(/Failed to initiate login.*HTTP 500/);
        });
    });
});
