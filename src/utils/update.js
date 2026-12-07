import axios from 'axios';
import fs from 'fs-extra';
import path from 'path';
import os from 'os';
import chalk from 'chalk';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const pkg = require('../../package.json');

const UPDATE_CHECK_INTERVAL = 10 * 60 * 1000; // 10 minutes

/**
 * The time of the last update check lives in its own file. Writing it into
 * ~/.sitepackconfig would race with the token refresh of another CLI run and
 * could overwrite a fresh token (or replace a broken config with just this key).
 */
export function getUpdateCheckPath() {
    return path.join(os.homedir(), '.sitepack-update-check');
}

export async function checkForUpdates() {
    try {
        const statePath = getUpdateCheckPath();
        let state = {};
        try {
            state = await fs.readJson(statePath);
        } catch (err) {
            // Missing or broken: check now.
        }

        const now = Date.now();
        const lastCheck = Number(state?.last_update_check) || 0;

        if (now - lastCheck < UPDATE_CHECK_INTERVAL) {
            return;
        }

        // Record the check before the request, so parallel runs do not all hit the registry.
        await fs.writeJson(statePath, { last_update_check: now }, { mode: 0o600 });

        const response = await axios.get('https://registry.npmjs.org/sitepack-cli/latest', {
            timeout: 2000 // Short timeout to not block CLI
        });

        const latestVersion = response.data.version;
        if (latestVersion && isNewerVersion(pkg.version, latestVersion)) {
            console.log(chalk.yellow(`\n┌──────────────────────────────────────────────────────────┐`));
            console.log(chalk.yellow(`│`) + `  Update available: ` + chalk.green(latestVersion) + ` (current: ${pkg.version})` + chalk.yellow(`    │`));
            console.log(chalk.yellow(`│`) + `  Run ` + chalk.cyan(`npm install -g sitepack-cli`) + ` to update.      ` + chalk.yellow(`│`));
            console.log(chalk.yellow(`└──────────────────────────────────────────────────────────┘\n`));
        }
    } catch (error) {
        // Silently fail update check
    }
}

/**
 * Splits "1.2.3" or "1.3.0-beta.1" into its numbers and its pre-release part.
 *
 * @param {string} version
 */
function parseVersion(version) {
    const [core, ...rest] = String(version).split('-');
    const numbers = core.split('.').map((part) => Number.parseInt(part, 10) || 0);
    while (numbers.length < 3) numbers.push(0);
    return { numbers, pre: rest.length > 0 ? rest.join('-') : null };
}

/**
 * Whether `latest` is a newer version than `current`, following semver order:
 * a release is newer than its own pre-releases (1.3.0 > 1.3.0-beta.1).
 *
 * @param {string} current
 * @param {string} latest
 */
export function isNewerVersion(current, latest) {
    const a = parseVersion(current);
    const b = parseVersion(latest);

    for (let i = 0; i < 3; i++) {
        if (b.numbers[i] !== a.numbers[i]) return b.numbers[i] > a.numbers[i];
    }
    if (a.pre === null) return false;
    if (b.pre === null) return true;
    return b.pre.localeCompare(a.pre, 'en', { numeric: true }) > 0;
}
