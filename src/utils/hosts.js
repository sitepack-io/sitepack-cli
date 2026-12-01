/**
 * Which hosts the CLI may talk to.
 *
 * The CLI sends the partner's token (themes:manage, apps:manage, sites:list,
 * console:access) to the API and to the theme/app sync host, and the refresh
 * token to the API. A host therefore only ever comes from the partner's own
 * global ~/.sitepackconfig or from an environment variable, never from a
 * sitepack.config.json in a project directory: such a file ships with every
 * theme or app repository a partner clones (audit finding T5).
 *
 * Even then a host has to be on the allowlist below. Local development hosts
 * are only accepted when SITEPACK_ALLOW_LOCAL_HOSTS=1 is set.
 */

export const LOCAL_HOSTS_FLAG = 'SITEPACK_ALLOW_LOCAL_HOSTS';

/** Every host setting, with its default, env variable and allowed hosts. */
export const HOST_SETTINGS = {
    base_url: {
        env: 'SITEPACK_API_URL',
        default: 'https://api.sitepack.eu',
        // admin.sitepack.eu was the CLI default before and serves the same API.
        hosts: ['api.sitepack.eu', 'admin.sitepack.eu'],
    },
    theme_cdn_url: {
        env: 'SITEPACK_THEME_CDN_URL',
        default: 'https://sync.sitepack.dev/themes',
        hosts: ['sync.sitepack.dev'],
    },
    app_cdn_url: {
        env: 'SITEPACK_APP_CDN_URL',
        default: 'https://sync.sitepack.dev/apps',
        hosts: ['sync.sitepack.dev'],
    },
    cdn_url: {
        env: 'SITEPACK_CDN_URL',
        default: 'https://cdn.sitepack.dev',
        hosts: ['cdn.sitepack.dev'],
    },
};

/** Keys a project sitepack.config.json may never set. */
export const PROJECT_FORBIDDEN_KEYS = [
    'base_url', 'baseUrl', 'theme_cdn_url', 'app_cdn_url', 'cdn_url',
    'access_token', 'refresh_token', 'client_id', 'expires_at', 'scopes',
];

export function localHostsAllowed() {
    const value = process.env[LOCAL_HOSTS_FLAG];
    return value === '1' || value === 'true';
}

function isLocalHost(hostname) {
    return hostname === 'localhost'
        || hostname === '127.0.0.1'
        || hostname === '[::1]'
        || hostname.endsWith('.localhost')
        || hostname.endsWith('.test');
}

/**
 * Validates a configured host URL and returns it without a trailing slash.
 *
 * @param {string} key - one of the HOST_SETTINGS keys
 * @param {string} value - the configured URL
 * @param {string} source - where the value came from, for the error message
 * @returns {string}
 */
export function assertAllowedUrl(key, value, source) {
    const setting = HOST_SETTINGS[key];
    let url;
    try {
        url = new URL(String(value));
    } catch {
        throw new Error(`Invalid ${key} "${value}" in ${source}.`);
    }

    const hostname = url.hostname.toLowerCase();
    const isProduction = url.protocol === 'https:' && url.port === '' && setting.hosts.includes(hostname);
    const isLocal = ['http:', 'https:'].includes(url.protocol) && isLocalHost(hostname);

    if (url.username || url.password || !(isProduction || (isLocal && localHostsAllowed()))) {
        const hint = isLocal
            ? ` Local development hosts need ${LOCAL_HOSTS_FLAG}=1.`
            : ` Allowed: ${setting.hosts.map((h) => `https://${h}`).join(', ')}.`;
        throw new Error(`Refusing to use ${key} "${value}" from ${source}: not a SitePack host.${hint}`);
    }

    return url.href.replace(/\/+$/, '');
}
