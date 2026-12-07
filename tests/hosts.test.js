import { describe, it, expect, vi, afterEach } from 'vitest';
import { HOST_SETTINGS, LOCAL_HOSTS_FLAG, assertAllowedUrl, localHostsAllowed } from '../src/utils/hosts.js';

describe('hosts', () => {
    afterEach(() => {
        vi.unstubAllEnvs();
    });

    it('returns an allowed production host without a trailing slash', () => {
        expect(assertAllowedUrl('base_url', 'https://API.sitepack.eu///', 'test')).toBe('https://api.sitepack.eu');
        expect(assertAllowedUrl('cdn_url', HOST_SETTINGS.cdn_url.default, 'test')).toBe('https://cdn.sitepack.dev');
    });

    it('rejects a value that is not a url', () => {
        expect(() => assertAllowedUrl('base_url', 'not a url', '$SITEPACK_API_URL'))
            .toThrow('Invalid base_url "not a url" in $SITEPACK_API_URL.');
    });

    it('lists the allowed hosts for a foreign host', () => {
        expect(() => assertAllowedUrl('theme_cdn_url', 'https://evil.example', 'test'))
            .toThrow('Allowed: https://sync.sitepack.dev.');
    });

    it.each([
        ['true', true],
        ['1', true],
        ['yes', false],
        ['', false],
    ])('reads %j for the local hosts flag', (value, allowed) => {
        vi.stubEnv(LOCAL_HOSTS_FLAG, value);

        expect(localHostsAllowed()).toBe(allowed);
    });

    it.each([
        'http://localhost:8000',
        'http://[::1]:8000',
        'https://core.localhost',
        'http://sitepack.test',
    ])('accepts the local host %s behind the flag', (url) => {
        vi.stubEnv(LOCAL_HOSTS_FLAG, '1');

        expect(assertAllowedUrl('base_url', url, 'test')).toBe(url);
    });

    it('rejects a local host with another protocol, even behind the flag', () => {
        vi.stubEnv(LOCAL_HOSTS_FLAG, '1');

        expect(() => assertAllowedUrl('base_url', 'ftp://localhost', 'test')).toThrow('Allowed: https://api.sitepack.eu');
    });

    it('rejects credentials in a local url', () => {
        vi.stubEnv(LOCAL_HOSTS_FLAG, '1');

        expect(() => assertAllowedUrl('base_url', 'http://user@localhost', 'test')).toThrow(`${LOCAL_HOSTS_FLAG}=1`);
    });
});
