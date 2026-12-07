import {spawn} from 'child_process';

// Arguments made of these characters mean the same to every shell, so they need no quotes.
const SAFE_ARGUMENT = /^[\w@%+=:,./\\-]+$/;

/**
 * Quotes one argument for the shell that runs it, so a path with spaces or a
 * character like & or ; stays a single argument and is never run as a command.
 *
 * @param {string} argument
 * @param {boolean} windows cmd.exe rules instead of POSIX sh rules
 */
export function quoteShellArgument(argument, windows) {
    const value = String(argument);
    if (SAFE_ARGUMENT.test(value)) return value;

    if (windows) {
        // Double quotes; backslashes before a quote (or at the end) are doubled, quotes escaped.
        const escaped = value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1');
        return `"${escaped}"`;
    }

    // Single quotes keep everything literal; a single quote itself is closed, escaped and reopened.
    return `'${value.replace(/'/g, `'\\''`)}'`;
}

export function runCommand(command, args, options = {}) {
    return new Promise((resolve, reject) => {
        // Passing arguments when shell: true is deprecated. We check if on Windows or if shell is explicitly set to true.
        const isWindows = process.platform === 'win32';
        const useShell = options.shell !== undefined ? options.shell : isWindows;

        let cmd = command;
        let cmdArgs = args;

        if (useShell) {
            // If shell is true, arguments should be concatenated with the command
            // We use an empty array for args to comply with the deprecation warning
            const quoted = args.map((arg) => quoteShellArgument(arg, isWindows));
            cmd = `${command}${quoted.length > 0 ? ' ' + quoted.join(' ') : ''}`;
            cmdArgs = [];
        }

        const child = spawn(cmd, cmdArgs, {
            ...options,
            stdio: ['inherit', 'pipe', 'pipe'],
            shell: useShell
        });

        let output = '';
        let errorOutput = '';

        child.stdout.on('data', (data) => {
            output += data.toString();
        });

        child.stderr.on('data', (data) => {
            errorOutput += data.toString();
        });

        // The command could not be started at all, for example because it is not installed.
        child.on('error', (err) => {
            reject(new Error(`Could not run ${command}: ${err.message}`));
        });

        child.on('close', (code) => {
            if (code !== 0) {
                const commandString = args.length > 0 ? `${command} ${args.join(' ')}` : command;
                reject(new Error(`Command failed: ${commandString}\n${errorOutput}`));
            } else {
                resolve(output.trim());
            }
        });
    });
}
