import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Command } from 'commander';

vi.mock('axios');
vi.mock('open', () => ({ default: vi.fn() }));
vi.mock('inquirer', () => ({
    default: { prompt: vi.fn(), Separator: class {} },
}));

const axios = (await import('axios')).default;
const open = (await import('open')).default;
const inquirer = (await import('inquirer')).default;
const { useTempAuthEnv } = await import('./helpers/auth-env.js');

const partnerCommands = (await import('../src/commands/partner.js')).default;
const { saveToken, saveSelectedPartner, getSelectedPartner } = await import('../src/utils/auth.js');

const PARTNERS = [
    { uuid: 'p1', company_name: 'Alpha BV' },
    { uuid: 'p2', name: 'Bravo' },
    { uuid: 'p3', name: 'Charlie' },
];

describe('sitepack partner:*', () => {
    let env;

    const run = async (name) => {
        const program = new Command();
        program.exitOverride();
        partnerCommands(program);
        await program.parseAsync(['node', 'sitepack', name]);
    };

    const text = () => env.output.join('\n');

    beforeEach(() => {
        env = useTempAuthEnv();
        axios.mockReset();
        open.mockReset();
        inquirer.prompt.mockReset();
    });

    afterEach(() => {
        env.cleanup();
    });

    describe('partner:organisations', () => {
        it('lists the organizations and marks the selected one', async () => {
            await saveToken({ access_token: 'abc' });
            await saveSelectedPartner('p2');
            axios.mockResolvedValue({ data: { partners: PARTNERS } });

            await run('partner:organisations');

            expect(text()).toContain('Your organizations:');
            expect(text()).toContain('Alpha BV (p1)');
            expect(text()).toContain('Bravo');
            expect(env.output.find((line) => line.includes('Bravo'))).toContain('● ');
            expect(env.output.find((line) => line.includes('Alpha BV'))).not.toContain('●');
            expect(text()).toContain('Charlie (p3)');
        });

        it('says so when there are no organizations', async () => {
            await saveToken({ access_token: 'abc' });
            axios.mockResolvedValue({ data: { partners: [] } });

            await run('partner:organisations');

            expect(text()).toContain('No organizations found.');
        });

        it('reports an error', async () => {
            await run('partner:organisations');

            expect(text()).toContain('Not logged in.');
        });
    });

    describe('partner:change-organisation', () => {
        it('stores the chosen organization', async () => {
            await saveToken({ access_token: 'abc' });
            axios.mockResolvedValue({ data: { partners: PARTNERS } });
            inquirer.prompt.mockResolvedValue({ partnerUuid: 'p1' });

            await run('partner:change-organisation');

            expect(await getSelectedPartner()).toBe('p1');
        });

        it('reports an error', async () => {
            await run('partner:change-organisation');

            expect(text()).toContain('Not logged in.');
            expect(inquirer.prompt).not.toHaveBeenCalled();
        });
    });

    describe('partner:create-organisation', () => {
        it('opens the register page on the partner portal', async () => {
            await run('partner:create-organisation');

            expect(open).toHaveBeenCalledWith('https://admin.sitepack.eu/partners/register');
            expect(text()).toContain('partner:change-organisation');
        });

        it('reports a failure', async () => {
            vi.stubEnv('SITEPACK_API_URL', 'https://evil.example');

            await run('partner:create-organisation');

            expect(open).not.toHaveBeenCalled();
            expect(text()).toContain('Failed to open browser:');
        });
    });

    describe('partner:sites', () => {
        it('lists the sites of the selected organization', async () => {
            await saveToken({ access_token: 'abc' });
            await saveSelectedPartner('p1');
            axios.mockResolvedValue({ data: { sites: [{ uuid: 's1', name: 'Shop', domain: 'shop.example' }] } });

            await run('partner:sites');

            expect(axios.mock.calls[0][0].params).toEqual({ partner: 'p1' });
            expect(text()).toContain('Sites:');
            expect(text()).toContain('Shop (shop.example) s1');
        });

        it('says so when the organization has no sites', async () => {
            await saveToken({ access_token: 'abc' });
            await saveSelectedPartner('p1');
            axios.mockResolvedValue({ data: { sites: [] } });

            await run('partner:sites');

            expect(text()).toContain('No sites found for this organization.');
        });

        it('reports an error', async () => {
            await saveSelectedPartner('p1');

            await run('partner:sites');

            expect(text()).toContain('Not logged in.');
        });
    });
});
