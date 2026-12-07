import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('axios');
vi.mock('open', () => ({ default: vi.fn() }));
vi.mock('inquirer', () => ({
    default: { prompt: vi.fn(), Separator: class Separator {} },
}));

const axios = (await import('axios')).default;
const open = (await import('open')).default;
const inquirer = (await import('inquirer')).default;
const { useTempAuthEnv } = await import('./helpers/auth-env.js');

const { saveToken, saveSelectedPartner, getSelectedPartner } = await import('../src/utils/auth.js');
const { getPartners, ensurePartnerSelected, selectPartner } = await import('../src/utils/partners.js');
const { getSites, selectSite } = await import('../src/utils/sites.js');

describe('partners', () => {
    let env;

    beforeEach(() => {
        env = useTempAuthEnv();
        axios.mockReset();
        open.mockReset();
        inquirer.prompt.mockReset();
    });

    afterEach(() => {
        env.cleanup();
    });

    describe('getPartners', () => {
        it('refuses without a token', async () => {
            await expect(getPartners()).rejects.toThrow('Not logged in. Use "sitepack login" to log in.');
            expect(axios).not.toHaveBeenCalled();
        });

        it('sorts the partners by company name, then name', async () => {
            await saveToken({ access_token: 'abc' });
            axios.mockResolvedValue({
                data: {
                    partners: [
                        { uuid: 'c', company_name: 'Charlie' },
                        { uuid: 'x' },
                        { uuid: 'a', name: 'Alpha' },
                        { uuid: 'b', company_name: 'Bravo' },
                    ],
                },
            });

            const partners = await getPartners();

            expect(partners.map((p) => p.uuid)).toEqual(['x', 'a', 'b', 'c']);
            expect(axios.mock.calls[0][0].url).toBe('https://api.sitepack.eu/api/console/partners');
        });

        it('returns an empty list when the response has no partners', async () => {
            await saveToken({ access_token: 'abc' });
            axios.mockResolvedValue({ data: {} });

            expect(await getPartners()).toEqual([]);
        });
    });

    describe('ensurePartnerSelected', () => {
        it('returns the selected partner without asking', async () => {
            await saveSelectedPartner('partner-1');

            expect(await ensurePartnerSelected()).toBe('partner-1');
            expect(inquirer.prompt).not.toHaveBeenCalled();
        });

        it('asks for a partner when none is selected', async () => {
            await saveToken({ access_token: 'abc' });
            axios.mockResolvedValue({ data: { partners: [{ uuid: 'partner-1', name: 'Only Name' }] } });
            inquirer.prompt.mockResolvedValue({ partnerUuid: 'partner-1' });

            expect(await ensurePartnerSelected()).toBe('partner-1');
            expect(env.output.join('\n')).toContain('No organization selected.');
            expect(env.output.join('\n')).toContain('Organization selected: Only Name');
        });
    });

    describe('selectPartner', () => {
        it('offers every partner plus a create option and stores the choice', async () => {
            await saveToken({ access_token: 'abc' });
            axios.mockResolvedValue({
                data: { partners: [{ uuid: 'p1', company_name: 'Partner One' }, { uuid: 'p2', name: 'Partner Two' }] },
            });
            inquirer.prompt.mockResolvedValue({ partnerUuid: 'p1' });

            expect(await selectPartner()).toBe('p1');

            const choices = inquirer.prompt.mock.calls[0][0][0].choices;
            expect(choices[0]).toEqual({ name: 'Partner One', value: 'p1' });
            expect(choices[1]).toEqual({ name: 'Partner Two', value: 'p2' });
            expect(choices[2]).toBeInstanceOf(inquirer.Separator);
            expect(choices[3].value).toBe('CREATE_NEW');
            expect(await getSelectedPartner()).toBe('p1');
            expect(env.output.join('\n')).toContain('Organization selected: Partner One');
        });

        it('opens the register page and exits for a new organization', async () => {
            await saveToken({ access_token: 'abc' });
            axios.mockResolvedValue({ data: { partners: [] } });
            inquirer.prompt.mockResolvedValue({ partnerUuid: 'CREATE_NEW' });
            vi.spyOn(process, 'exit').mockImplementation((code) => {
                throw new Error(`exit ${code}`);
            });

            await expect(selectPartner()).rejects.toThrow('exit 0');

            expect(open).toHaveBeenCalledWith('https://admin.sitepack.eu/partners/register');
            expect(await getSelectedPartner()).toBeNull();
        });

        it('stops without saving when exiting for a new organization returns', async () => {
            await saveToken({ access_token: 'abc' });
            axios.mockResolvedValue({ data: { partners: [{ uuid: 'p1', company_name: 'Partner One' }] } });
            inquirer.prompt.mockResolvedValue({ partnerUuid: 'CREATE_NEW' });
            vi.spyOn(process, 'exit').mockImplementation(() => undefined);

            expect(await selectPartner()).toBeNull();

            expect(open).toHaveBeenCalledWith('https://admin.sitepack.eu/partners/register');
            expect(await getSelectedPartner()).toBeNull();
        });

        it('falls back to the uuid when the chosen partner has no name', async () => {
            await saveToken({ access_token: 'abc' });
            axios.mockResolvedValue({ data: { partners: [{ uuid: 'p1' }] } });
            inquirer.prompt.mockResolvedValue({ partnerUuid: 'p1' });

            expect(await selectPartner()).toBe('p1');
            expect(env.output.join('\n')).toContain('Organization selected: p1');
        });
    });
});

describe('sites', () => {
    let env;

    beforeEach(() => {
        env = useTempAuthEnv();
        axios.mockReset();
        inquirer.prompt.mockReset();
    });

    afterEach(() => {
        env.cleanup();
    });

    it('refuses to list sites without a token', async () => {
        await expect(getSites('p1')).rejects.toThrow('Not logged in.');
        expect(axios).not.toHaveBeenCalled();
    });

    it('lists the sites of a partner', async () => {
        await saveToken({ access_token: 'abc' });
        axios.mockResolvedValue({ data: { sites: [{ uuid: 's1' }] } });

        expect(await getSites('p1')).toEqual([{ uuid: 's1' }]);
        expect(axios.mock.calls[0][0]).toMatchObject({
            url: 'https://api.sitepack.eu/api/console/sites',
            params: { partner: 'p1' },
        });
    });

    it('returns an empty list when the response has no sites', async () => {
        await saveToken({ access_token: 'abc' });
        axios.mockResolvedValue({ data: {} });

        expect(await getSites('p1')).toEqual([]);
    });

    it('lets the developer pick a site', async () => {
        inquirer.prompt.mockResolvedValue({ siteUuid: 's2' });

        const siteUuid = await selectSite([
            { uuid: 's1', name: 'Shop', domain: 'shop.example' },
            { uuid: 's2', name: 'Blog', domain: 'blog.example' },
        ]);

        expect(siteUuid).toBe('s2');
        expect(inquirer.prompt.mock.calls[0][0][0].choices).toEqual([
            { name: 'Shop (shop.example)', value: 's1' },
            { name: 'Blog (blog.example)', value: 's2' },
        ]);
    });
});
