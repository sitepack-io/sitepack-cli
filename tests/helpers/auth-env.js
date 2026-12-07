import { vi } from 'vitest';
import os from 'os';
import path from 'path';
import fs from 'fs';
import fsExtra from 'fs-extra';

/** Every environment variable that changes which host the CLI talks to. */
export const HOST_ENV_VARS = [
    'SITEPACK_API_URL',
    'SITEPACK_THEME_CDN_URL',
    'SITEPACK_APP_CDN_URL',
    'SITEPACK_CDN_URL',
    'SITEPACK_ALLOW_LOCAL_HOSTS',
];

/**
 * Points the CLI at a fresh temporary home and working directory, clears the
 * host environment variables and captures console output, so a test never
 * reads or writes the real ~/.sitepackconfig.
 *
 * Call it from a beforeEach and call the returned cleanup from an afterEach.
 *
 * @returns {{ home: string, cwd: string, output: string[], configPath: string, cleanup: () => void }}
 */
export function useTempAuthEnv() {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'sitepack-home-'));
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'sitepack-cwd-'));
    const output = [];

    vi.spyOn(os, 'homedir').mockReturnValue(home);
    vi.spyOn(process, 'cwd').mockReturnValue(cwd);
    vi.spyOn(console, 'log').mockImplementation((message = '') => output.push(String(message)));
    vi.spyOn(console, 'error').mockImplementation((message = '') => output.push(String(message)));
    vi.spyOn(console, 'warn').mockImplementation((message = '') => output.push(String(message)));

    for (const name of HOST_ENV_VARS) {
        vi.stubEnv(name, '');
    }

    return {
        home,
        cwd,
        output,
        configPath: path.join(home, '.sitepackconfig'),
        cleanup() {
            vi.unstubAllEnvs();
            fsExtra.removeSync(home);
            fsExtra.removeSync(cwd);
        },
    };
}
