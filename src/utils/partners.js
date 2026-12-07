import axios from 'axios';
import inquirer from 'inquirer';
import open from 'open';
import chalk from 'chalk';
import { getBaseUrl, getPortalUrl, getToken, saveSelectedPartner, getSelectedPartner, callApi } from './auth.js';

export async function getPartners() {
    const baseUrl = await getBaseUrl();
    const token = await getToken();

    if (!token || !token.access_token) {
        throw new Error('Not logged in. Use "sitepack login" to log in.');
    }

    const response = await callApi({
        method: 'get',
        url: `${baseUrl}/api/console/partners`
    });

    const partners = response.data.partners || [];

    // Sort partners by company_name
    partners.sort((a, b) => (a.company_name || a.name || '').localeCompare(b.company_name || b.name || ''));

    return partners;
}

export async function ensurePartnerSelected() {
    const selectedPartnerUuid = await getSelectedPartner();
    if (selectedPartnerUuid) {
        return selectedPartnerUuid;
    }

    console.log(chalk.yellow('No organization selected. Please select one first.'));
    return await selectPartner();
}

export async function selectPartner() {
    const partners = await getPartners();

    const choices = [
        ...partners.map(p => ({
            name: p.company_name || p.name,
            value: p.uuid
        })),
        new inquirer.Separator(),
        {
            name: 'Create a new organization...',
            value: 'CREATE_NEW'
        }
    ];

    const { partnerUuid } = await inquirer.prompt([
        {
            type: 'list',
            name: 'partnerUuid',
            message: 'Select an organization (partner account):',
            choices: choices
        }
    ]);

    if (partnerUuid === 'CREATE_NEW') {
        // Organizations are created in the admin portal, not on the API host.
        const registerUrl = `${await getPortalUrl()}/partners/register`;
        console.log(`\nOpening your browser to create a new organization: ${registerUrl}`);
        await open(registerUrl);
        console.log('Once you have created the organization, please run this command again.');
        process.exit(0);
        return null;
    }

    await saveSelectedPartner(partnerUuid);
    const selectedPartner = partners.find(p => p.uuid === partnerUuid);
    const label = selectedPartner?.company_name || selectedPartner?.name || partnerUuid;
    console.log(chalk.green(`Organization selected: ${label}`));

    return partnerUuid;
}
