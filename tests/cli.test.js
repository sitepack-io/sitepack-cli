import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createRequire } from 'module';

vi.mock('axios');

vi.mock('../src/utils/auth.js', async (importOriginal) => ({
    ...(await importOriginal()),
    isTokenValid: vi.fn(),
    whoami: vi.fn(),
    getSelectedPartner: vi.fn(),
}));
vi.mock('../src/utils/partners.js', () => ({
    ensurePartnerSelected: vi.fn(),
    getPartners: vi.fn(),
}));
vi.mock('../src/utils/update.js', () => ({ checkForUpdates: vi.fn() }));

const stub = async (...names) => (await import('./helpers/cli-stub-command.js')).stubCommandModule(...names);
vi.mock('../src/commands/login.js', () => stub('login'));
vi.mock('../src/commands/logout.js', () => stub('logout'));
vi.mock('../src/commands/whoami.js', () => stub('whoami'));
vi.mock('../src/commands/app-init.js', () => stub('app:init'));
vi.mock('../src/commands/app-publish.js', () => stub('app:publish'));
vi.mock('../src/commands/app-link.js', () => stub('app:link'));
vi.mock('../src/commands/theme-init.js', () => stub('theme:init'));
vi.mock('../src/commands/theme-link.js', () => stub('theme:link'));
vi.mock('../src/commands/theme-watch.js', () => stub('theme:watch'));
vi.mock('../src/commands/theme-publish.js', () => stub('theme:publish'));
vi.mock('../src/commands/theme-verify.js', () => stub('theme:verify'));
vi.mock('../src/commands/themes-diff.js', () => stub('themes:diff'));
vi.mock('../src/commands/partner.js', () => stub('partner:organisations', 'partner:change-organisation'));

const { isTokenValid, whoami, getSelectedPartner } = await import('../src/utils/auth.js');
const { ensurePartnerSelected, getPartners } = await import('../src/utils/partners.js');
const { checkForUpdates } = await import('../src/utils/update.js');
const { stubActions } = await import('./helpers/cli-stub-command.js');
const {
    run,
    buildProgram,
    getWelcomeMessage,
    helpInformation,
    reportFailure,
    skipValidationCommands,
} = await import('../src/cli.js');

const pkg = createRequire(import.meta.url)('../package.json');

// Strips ANSI colour codes so assertions do not depend on the terminal.
const plain = (text) => String(text).replace(/\u001b\[[0-9;]*m/g, '');

const argv = (...args) => ['node', 'sitepack', ...args];

describe('sitepack cli', () => {
    let logs;
    let errors;
    let exit;

    beforeEach(() => {
        logs = [];
        errors = [];
        vi.spyOn(console, 'log').mockImplementation((message) => logs.push(plain(message)));
        vi.spyOn(console, 'error').mockImplementation((message) => errors.push(plain(message)));
        exit = vi.spyOn(process, 'exit').mockImplementation(() => undefined);

        isTokenValid.mockReset().mockResolvedValue(false);
        whoami.mockReset().mockResolvedValue(null);
        getSelectedPartner.mockReset().mockResolvedValue(null);
        ensurePartnerSelected.mockReset().mockResolvedValue('partner-1');
        getPartners.mockReset().mockResolvedValue([]);
        checkForUpdates.mockReset().mockResolvedValue(undefined);
        for (const action of Object.values(stubActions)) {
            action.mockReset().mockResolvedValue(undefined);
        }
    });

    describe('getWelcomeMessage', () => {
        it('shows the not logged in status when there is no valid token', async () => {
            const message = plain(await getWelcomeMessage());

            expect(message).toContain('@@@@@@');
            expect(message).toContain('Status: Not logged in');
            expect(message).toContain('Run "sitepack login" to connect your account.');
            expect(whoami).not.toHaveBeenCalled();
        });

        it('shows only the art when whoami returns nobody', async () => {
            isTokenValid.mockResolvedValue(true);

            const message = plain(await getWelcomeMessage());

            expect(message).not.toContain('Logged in as');
            expect(message).not.toContain('Not logged in');
        });

        it('shows the user and the selected organization by company name', async () => {
            isTokenValid.mockResolvedValue(true);
            whoami.mockResolvedValue({ first_name: 'Jane', last_name: 'Doe', email: 'jane@example.com' });
            getSelectedPartner.mockResolvedValue('partner-1');
            getPartners.mockResolvedValue([
                { uuid: 'partner-0', company_name: 'Other BV' },
                { uuid: 'partner-1', company_name: 'Test Partner BV', name: 'Test' },
            ]);

            const message = plain(await getWelcomeMessage());

            expect(message).toContain('Logged in as: Jane Doe (jane@example.com)');
            expect(message).toContain('Active organization: Test Partner BV');
            expect(message.endsWith('\n\n')).toBe(true);
        });

        it('falls back to the email and the partner name', async () => {
            isTokenValid.mockResolvedValue(true);
            whoami.mockResolvedValue({ email: 'jane@example.com' });
            getSelectedPartner.mockResolvedValue('partner-1');
            getPartners.mockResolvedValue([{ uuid: 'partner-1', name: 'Plain Name' }]);

            const message = plain(await getWelcomeMessage());

            expect(message).toContain('Logged in as: jane@example.com (jane@example.com)');
            expect(message).toContain('Active organization: Plain Name');
        });

        it('shows the uuid when the selected organization is not in the list', async () => {
            isTokenValid.mockResolvedValue(true);
            whoami.mockResolvedValue({ first_name: 'Jane', email: 'jane@example.com' });
            getSelectedPartner.mockResolvedValue('partner-9');
            getPartners.mockResolvedValue([{ uuid: 'partner-1', company_name: 'Test Partner BV' }]);

            const message = plain(await getWelcomeMessage());

            expect(message).toContain('Logged in as: Jane (jane@example.com)');
            expect(message).toContain('Active organization: partner-9');
        });

        it('shows the uuid when the organizations cannot be loaded', async () => {
            isTokenValid.mockResolvedValue(true);
            whoami.mockResolvedValue({ last_name: 'Doe', email: 'jane@example.com' });
            getSelectedPartner.mockResolvedValue('partner-1');
            getPartners.mockRejectedValue(new Error('offline'));

            const message = plain(await getWelcomeMessage());

            expect(message).toContain('Logged in as: Doe (jane@example.com)');
            expect(message).toContain('Active organization: partner-1');
        });

        it('asks to select an organization when none is selected', async () => {
            isTokenValid.mockResolvedValue(true);
            whoami.mockResolvedValue({ first_name: 'Jane', email: 'jane@example.com' });

            const message = plain(await getWelcomeMessage());

            expect(message).toContain('No organization selected. Use "sitepack partner:change-organisation" to select one.');
            expect(getPartners).not.toHaveBeenCalled();
        });

        it('ignores errors while looking up the user', async () => {
            isTokenValid.mockResolvedValue(true);
            whoami.mockRejectedValue(new Error('boom'));

            const message = plain(await getWelcomeMessage());

            expect(message).toContain('@@@@@@');
            expect(message).not.toContain('Logged in as');
        });
    });

    describe('helpInformation', () => {
        it('lists every command group and the global options', () => {
            const help = plain(helpInformation());

            expect(help).toContain('Usage: sitepack [command]');
            for (const command of [
                'app:init', 'app:publish', 'app:link',
                'theme:init', 'theme:link', 'theme:watch', 'theme:verify', 'theme:publish', 'themes:diff',
                'partner:organisations', 'partner:change-organisation', 'partner:create-organisation', 'partner:sites',
                'login', 'logout', 'whoami',
            ]) {
                expect(help).toContain(command);
            }
            expect(help).toContain('-V, --version   output the version number');
            expect(help).toContain('Documentation & Examples: https://sitepack.dev/');
        });
    });

    describe('buildProgram', () => {
        it('registers the commands, the version and the custom help', async () => {
            const program = buildProgram('WELCOME TEXT\n');
            program.exitOverride();
            let written = '';
            program.configureOutput({ writeOut: (text) => { written += text; } });

            expect(program.name()).toBe('sitepack');
            expect(program.version()).toBe(pkg.version);
            expect(program.description()).toContain('Documentation & Examples: https://sitepack.dev/');
            expect(program.commands.map((command) => command.name())).toEqual([
                'login', 'logout', 'whoami',
                'app:init', 'app:publish', 'app:link',
                'theme:init', 'theme:link', 'theme:watch', 'theme:publish', 'theme:verify', 'themes:diff',
                'partner:organisations', 'partner:change-organisation',
            ]);

            await expect(program.parseAsync(argv('--help'))).rejects.toMatchObject({ code: 'commander.helpDisplayed' });
            expect(written.startsWith('WELCOME TEXT\n')).toBe(true);
            expect(written).toContain(helpInformation());
        });
    });

    describe('reportFailure', () => {
        it('reports an expired session', () => {
            reportFailure({ response: { status: 401, data: {} } });

            expect(errors).toEqual(['\nYour session has expired. Run "sitepack login" to log in again.']);
            expect(exit).toHaveBeenCalledWith(1);
        });

        it('describes an API error', () => {
            reportFailure({ response: { status: 422, data: { message: 'Name is required' } } });

            expect(errors).toHaveLength(1);
            expect(errors[0]).toContain('Name is required');
            expect(exit).toHaveBeenCalledWith(1);
        });

        it('prints the message of a plain error', () => {
            reportFailure(new Error('Something broke'));

            expect(errors).toEqual(['\nError: Something broke']);
            expect(exit).toHaveBeenCalledWith(1);
        });

        it('copes with a missing error', () => {
            reportFailure(undefined);

            expect(errors).toEqual(['\nError: undefined']);
            expect(exit).toHaveBeenCalledWith(1);
        });
    });

    describe('run', () => {
        it.each(skipValidationCommands.filter((command) => command && !command.startsWith('-') && command !== 'help'))(
            'skips the login check for %s',
            async (command) => {
                await run(argv(command));

                expect(checkForUpdates).toHaveBeenCalledTimes(1);
                expect(isTokenValid).toHaveBeenCalledTimes(1); // only the welcome message
                expect(stubActions[command]).toHaveBeenCalledTimes(1);
                expect(logs).toEqual([]);
            },
        );

        it('warns when the session is not valid but still runs the command', async () => {
            await run(argv('app:publish'));

            expect(logs).toEqual([
                '⚠ Warning: No active connection found or your session has expired. Please run "sitepack login" to authorize this CLI.\n',
            ]);
            expect(ensurePartnerSelected).not.toHaveBeenCalled();
            expect(stubActions['app:publish']).toHaveBeenCalledTimes(1);
        });

        it.each(['app:init', 'theme:publish'])('makes sure an organization is selected for %s', async (command) => {
            isTokenValid.mockResolvedValue(true);

            await run(argv(command));

            expect(ensurePartnerSelected).toHaveBeenCalledTimes(1);
            expect(stubActions[command]).toHaveBeenCalledTimes(1);
            expect(exit).not.toHaveBeenCalled();
        });

        it('does not ask for an organization for other commands', async () => {
            isTokenValid.mockResolvedValue(true);

            await run(argv('logout'));

            expect(ensurePartnerSelected).not.toHaveBeenCalled();
            expect(stubActions.logout).toHaveBeenCalledTimes(1);
            expect(logs).toEqual([]);
        });

        it('reports a failing organization selection', async () => {
            isTokenValid.mockResolvedValue(true);
            ensurePartnerSelected.mockRejectedValue(new Error('No organizations found'));

            await run(argv('theme:watch'));

            expect(errors).toEqual(['\nError: No organizations found']);
            expect(exit).toHaveBeenCalledWith(1);
        });

        it('reports a failing command', async () => {
            stubActions.logout.mockRejectedValue({ response: { status: 401, data: {} } });

            await run(argv('logout'));

            expect(errors).toEqual(['\nYour session has expired. Run "sitepack login" to log in again.']);
            expect(exit).toHaveBeenCalledWith(1);
        });
    });
});
