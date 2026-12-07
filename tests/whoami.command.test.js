import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Command } from 'commander';

vi.mock('axios');
vi.mock('open', () => ({ default: vi.fn() }));

const axios = (await import('axios')).default;
const { useTempAuthEnv } = await import('./helpers/auth-env.js');

const whoamiCommand = (await import('../src/commands/whoami.js')).default;
const { saveToken, saveSelectedPartner } = await import('../src/utils/auth.js');

const WHOAMI_URL = 'https://api.sitepack.eu/api/authentication/oauth/whoami';
const PARTNERS_URL = 'https://api.sitepack.eu/api/console/partners';

describe('sitepack whoami', () => {
    let env;

    const run = async () => {
        const program = new Command();
        program.exitOverride();
        whoamiCommand(program);
        await program.parseAsync(['node', 'sitepack', 'whoami']);
    };

    const text = () => env.output.join('\n');

    /**
     * Answers the whoami and partners endpoints. Pass an Error to make one fail.
     */
    const respond = ({ user, partners }) => {
        axios.mockImplementation(async (config) => {
            const body = config.url === WHOAMI_URL ? user : config.url === PARTNERS_URL ? partners : undefined;
            if (body instanceof Error) {
                throw body;
            }
            return { data: body };
        });
    };

    beforeEach(() => {
        env = useTempAuthEnv();
        axios.mockReset();
        axios.post.mockReset();
    });

    afterEach(() => {
        env.cleanup();
    });

    it('says so when not logged in', async () => {
        await run();

        expect(text()).toContain('Not logged in. Use: sitepack login');
        expect(axios).not.toHaveBeenCalled();
    });

    it('says so when the session expired and cannot be refreshed', async () => {
        await saveToken({ access_token: 'abc', expires_at: Date.now() - 1 });

        await run();

        expect(text()).toContain('Your session has expired.');
        expect(axios).not.toHaveBeenCalled();
    });

    it('shows the user and the full active organization', async () => {
        await saveToken({ access_token: 'abc' });
        await saveSelectedPartner('p1');
        respond({
            user: { first_name: 'Ada', last_name: 'Lovelace', email: 'ada@example.com', organization: 'Ada Personal' },
            partners: {
                partners: [{
                    uuid: 'p1', company_name: 'Alpha BV', role: 'owner', vat_number: 'NL000099998B57', website: 'https://alpha.example',
                }],
            },
        });

        await run();

        expect(text()).toContain('Name: Ada Lovelace');
        expect(text()).toContain('Email: ada@example.com');
        expect(text()).toContain('Personal Organization: Ada Personal');
        expect(text()).toContain('Active Organization');
        expect(text()).toContain('Name: Alpha BV');
        expect(text()).toContain('UUID: p1');
        expect(text()).toContain('Your Role: owner');
        expect(text()).toContain('VAT Number: NL000099998B57');
        expect(text()).toContain('Website: https://alpha.example');
    });

    it('falls back for missing user and organization details', async () => {
        await saveToken({ access_token: 'abc' });
        await saveSelectedPartner('p1');
        respond({ user: {}, partners: { partners: [{ uuid: 'p1', name: 'Bravo' }] } });

        await run();

        expect(text()).toContain('Name: N/A N/A');
        expect(text()).toContain('Email: N/A');
        expect(text()).not.toContain('Personal Organization');
        expect(text()).toContain('Name: Bravo');
        expect(text()).not.toContain('Your Role');
        expect(text()).not.toContain('VAT Number');
        expect(text()).not.toContain('Website');
    });

    it('shows the uuid when the selected organization is not in the list', async () => {
        await saveToken({ access_token: 'abc' });
        await saveSelectedPartner('gone');
        respond({ user: { email: 'ada@example.com' }, partners: { partners: [] } });

        await run();

        expect(text()).toContain('UUID: gone (Details not found)');
    });

    it('shows the uuid when the organizations cannot be fetched', async () => {
        await saveToken({ access_token: 'abc' });
        await saveSelectedPartner('p1');
        respond({ user: { email: 'ada@example.com' }, partners: new Error('offline') });

        await run();

        expect(text()).toContain('Active Organization');
        expect(text()).toContain('UUID: p1');
        expect(text()).not.toContain('Details not found');
    });

    it('points to partner:change-organisation without an active organization', async () => {
        await saveToken({ access_token: 'abc' });
        respond({ user: { email: 'ada@example.com' } });

        await run();

        expect(text()).toContain('No active organization selected.');
        expect(text()).toContain('sitepack partner:change-organisation');
    });

    it('says so when the server returns no user', async () => {
        await saveToken({ access_token: 'abc' });
        respond({ user: new Error('offline') });

        await run();

        expect(text()).toContain('Could not retrieve user information from the server.');
    });

    it('reports an unexpected error while printing', async () => {
        await saveToken({ access_token: 'abc' });
        respond({ user: { email: 'ada@example.com' } });
        console.log.mockImplementationOnce(() => {
            throw new Error('stdout closed');
        });

        await run();

        expect(text()).toContain('Error retrieving user info: stdout closed');
    });
});
