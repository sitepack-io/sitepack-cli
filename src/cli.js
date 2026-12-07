import { Command } from 'commander';
import chalk from 'chalk';
import { createRequire } from 'module';
import { isTokenValid, whoami, getSelectedPartner, isRejectedToken } from './utils/auth.js';
import { describeApiError } from './utils/response.js';
import { checkForUpdates } from './utils/update.js';
import loginCommand from './commands/login.js';
import logoutCommand from './commands/logout.js';
import whoamiCommand from './commands/whoami.js';
import appInitCommand from './commands/app-init.js';
import appPublishCommand from './commands/app-publish.js';
import appLinkCommand from './commands/app-link.js';
import themeInitCommand from './commands/theme-init.js';
import themeLinkCommand from './commands/theme-link.js';
import themeWatchCommand from './commands/theme-watch.js';
import themePublishCommand from './commands/theme-publish.js';
import themeVerifyCommand from './commands/theme-verify.js';
import themesDiffCommand from './commands/themes-diff.js';
import partnerCommands from './commands/partner.js';
import { ensurePartnerSelected, getPartners } from './utils/partners.js';

const require = createRequire(import.meta.url);
const pkg = require('../package.json');

const welcomeArt = `
                                                           
                                                           
        @@@@@@                                @@@@@        
        @@@@@@@@@@@   @@@@@@@@@@@@@@@@  @@@@@@@@@@@        
        @@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@        
        @@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@        
        @@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@        
         @@@@@@@          @@@@@@@          @@@@@@@         
         @@@@@    @@@@@@    @@@    @@@@@@    @@@@@         
         @@@@   @@@@@@@@@@   @   @@@@@@@@@@   @@@@         
        @@@@@  @@@@@@  @@@@     @@@@@@   @@@   @@@@        
        @@@@   @@@ @    @@@@    @@@ @@    @@@  @@@@        
        @@@@   @@@      @@@@    @@@@     @@@   @@@@        
        @@@@@   @@@@@@@@@@@@@@@@@@@@@@@@@@@@  @@@@@        
         @@@@@    @@@@@@@  @@@@@@  @@@@@@@    @@@@@        
         @@@@@@            @@@@             @@@@@@         
          @@@@@@@@@    @@@@@@@@@@@@@     @@@@@@@@          
            @@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@            
              @@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@              
 @@@@@        @@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@        @@@@@ 
  @@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@  
  @@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@  
  @@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@  
   @@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@   
     @@@@@@@@@ @@@@@@@@@@@@@@@@@@@@@@@@@@@@@  @@@@@@@@     
               @@@@@@@@@@@@@@@@@@@@@@@@@@@@@               
                @@@@@@@@@@@@@@@@@@@@@@@@@@@                
                 @@@@@@@@@@@@@@@@@@@@@@@@@                 
                   @@@@@@@@@@@@@@@@@@@@@@                  
                      @@@@@@@@@@@@@@@@                     
                         @@@@@@@@@                         
                             @                             
                                                           
`;

/**
 * Commands that run without the login warning or the organization check.
 */
export const skipValidationCommands = [undefined, 'login', 'help', '--help', '-h', '--version', '-V', 'whoami', 'partner:organisations', 'partner:change-organisation', 'theme:verify'];

/**
 * Builds the text shown above the help output: the logo plus the login status.
 *
 * @returns {Promise<string>}
 */
export async function getWelcomeMessage() {
    let message = welcomeArt;
    
    if (await isTokenValid()) {
        try {
            const user = await whoami();
            if (user) {
                const userName = `${user.first_name || ''} ${user.last_name || ''}`.trim() || user.email;
                message += chalk.cyan(`  Logged in as: ${chalk.bold(userName)} (${user.email})\n`);
                
                const selectedPartnerUuid = await getSelectedPartner();
                if (selectedPartnerUuid) {
                    try {
                        const partners = await getPartners();
                        const partner = partners.find(p => p.uuid === selectedPartnerUuid);
                        if (partner) {
                            message += chalk.cyan(`  Active organization: ${chalk.bold(partner.company_name || partner.name)}\n`);
                        } else {
                            message += chalk.cyan(`  Active organization: ${chalk.bold(selectedPartnerUuid)}\n`);
                        }
                    } catch (e) {
                        message += chalk.cyan(`  Active organization: ${chalk.bold(selectedPartnerUuid)}\n`);
                    }
                } else {
                    message += chalk.yellow(`  No organization selected. Use "sitepack partner:change-organisation" to select one.\n`);
                }
                message += '\n';
            }
        } catch (err) {
            // Ignore errors in welcome message
        }
    } else {
        message += chalk.yellow(`  Status: ${chalk.bold('Not logged in')}\n`);
        message += chalk.gray(`  Run "sitepack login" to connect your account.\n\n`);
    }
    
    return message;
}

/**
 * The custom help listing printed by "sitepack --help".
 *
 * @returns {string}
 */
export function helpInformation() {
    return `
Usage: sitepack [command]

${chalk.bold('apps')}
    ${chalk.cyan('app:init')}      - Start a new SitePack app project
    ${chalk.cyan('app:publish')}   - Publish the app to SitePack (full sync and release)
    ${chalk.cyan('app:link')}      - Link an existing app directory to SitePack (registers a new uuid)

${chalk.bold('themes')}
    ${chalk.cyan('theme:init')}    - Start a new SitePack theme project
    ${chalk.cyan('theme:link')}    - Link an existing theme directory to SitePack (registers a new uuid)
    ${chalk.cyan('theme:watch')}   - Watch for changes in the theme directory and sync to SitePack
    ${chalk.cyan('theme:verify')}  - Check the theme against the SitePack requirements (offline)
    ${chalk.cyan('theme:publish')} - Publish the theme to SitePack (full sync and release)
    ${chalk.cyan('themes:diff')}   - Show which themes in a folder have unpublished changes

${chalk.bold('partners')}
    ${chalk.cyan('partner:organisations')}        - List all organizations you have access to
    ${chalk.cyan('partner:change-organisation')} - Select a different organization to work with
    ${chalk.cyan('partner:create-organisation')} - Open the browser to create a new organization
    ${chalk.cyan('partner:sites')}                - List the sites linked to the selected organization

${chalk.bold('account')}
    ${chalk.cyan('login')}       - Connect the CLI interface with your SitePack account
    ${chalk.cyan('logout')}      - Disconnect the CLI from your SitePack account
    ${chalk.cyan('whoami')}      - Show the currently logged in user

Documentation & Examples: https://sitepack.dev/

Options:
    -V, --version   output the version number
    -h, --help      display help for command
`;
}

/**
 * Creates the commander program with every command registered.
 *
 * @param {string} welcomeMessage - text shown before the help output
 * @returns {Command}
 */
export function buildProgram(welcomeMessage) {
    const program = new Command();

    program
        .name('sitepack')
        .description('SitePack Official CLI - Build your ecosystem\n\nDocumentation & Examples: https://sitepack.dev/')
        .version(pkg.version);

    program.addHelpText('before', welcomeMessage);
    program.helpInformation = helpInformation;

    loginCommand(program);
    logoutCommand(program);
    whoamiCommand(program);
    appInitCommand(program);
    appPublishCommand(program);
    appLinkCommand(program);
    themeInitCommand(program);
    themeLinkCommand(program);
    themeWatchCommand(program);
    themePublishCommand(program);
    themeVerifyCommand(program);
    themesDiffCommand(program);
    partnerCommands(program);

    return program;
}

/**
 * Prints a failed command as one readable line instead of an axios dump.
 *
 * @param {any} err
 */
export function reportFailure(err) {
    if (isRejectedToken(err)) {
        console.error(chalk.red('\nYour session has expired. Run "sitepack login" to log in again.'));
    } else {
        console.error(chalk.red(`\nError: ${err?.response ? describeApiError(err) : err?.message}`));
    }
    process.exit(1);
}

/**
 * Runs the CLI for the given argv (as in process.argv).
 *
 * @param {string[]} argv
 */
export async function run(argv) {
    const welcomeMessage = await getWelcomeMessage();
    const program = buildProgram(welcomeMessage);

    // Check for updates (max once every 10 minutes)
    await checkForUpdates();

    // Check for authentication and show warning if not logged in
    const currentCommand = argv[2];

    if (!skipValidationCommands.includes(currentCommand)) {
        const isValid = await isTokenValid();
        if (!isValid) {
            console.log(chalk.yellow('⚠ Warning: No active connection found or your session has expired. Please run "sitepack login" to authorize this CLI.\n'));
        } else if (currentCommand.startsWith('app:') || currentCommand.startsWith('theme:')) {
            // If logged in, check if a partner is selected for app and theme commands
            try {
                await ensurePartnerSelected();
            } catch (err) {
                reportFailure(err);
            }
        }
    }

    try {
        await program.parseAsync(argv);
    } catch (err) {
        reportFailure(err);
    }
}
