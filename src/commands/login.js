import chalk from 'chalk';
import { performLogin } from '../utils/auth.js';
import { selectPartner } from '../utils/partners.js';

export default function(program) {
    program
        .command('login')
        .description('Connect the CLI interface with your SitePack account')
        .action(async () => {
            let token;
            try {
                token = await performLogin();
            } catch (err) {
                console.error(chalk.red('Authentication failed: ' + err.message));
                return;
            }

            const scopesInfo = token.scopes && token.scopes.length > 0 ? ' Your scopes: ' + token.scopes.join(', ') : '';
            console.log(chalk.green('✅ Logged in successfully!' + scopesInfo));

            // After successful login, directly show the choice to select the partner organisation.
            // The login itself already succeeded, so a failure here is not an authentication error.
            try {
                await selectPartner();
            } catch (err) {
                console.error(chalk.red(`Could not select an organization: ${err.message}`));
                console.error(chalk.yellow('You are logged in. Run "sitepack partner:change-organisation" to pick one.'));
            }
        });
}
