import { describe, it, expect, vi, afterEach } from 'vitest';
import { EventEmitter } from 'events';

vi.mock('child_process', async (importOriginal) => {
    const actual = await importOriginal();
    return { ...actual, spawn: vi.fn(actual.spawn) };
});

const { spawn } = await import('child_process');
const { runCommand, quoteShellArgument } = await import('../src/utils/command.js');

const node = process.execPath;

/**
 * A stand-in child process that closes with the given code on the next tick.
 */
function fakeChild(code = 0, stdout = '') {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    setImmediate(() => {
        if (stdout) child.stdout.emit('data', Buffer.from(stdout));
        child.emit('close', code);
    });
    return child;
}

describe('runCommand', () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform');

    afterEach(() => {
        Object.defineProperty(process, 'platform', platform);
    });

    it('resolves with the trimmed stdout of a command run without a shell', async () => {
        const output = await runCommand(node, ['-e', 'process.stdout.write("  hello world \\n")']);

        expect(output).toBe('hello world');
        expect(spawn).toHaveBeenLastCalledWith(node, ['-e', 'process.stdout.write("  hello world \\n")'], {
            stdio: ['inherit', 'pipe', 'pipe'],
            shell: false,
        });
    });

    it('passes extra spawn options through', async () => {
        const output = await runCommand(node, ['-e', 'process.stdout.write(process.cwd())'], { cwd: '/' });

        expect(output).toBe('/');
    });

    it('rejects with the command and stderr when it fails', async () => {
        await expect(
            runCommand(node, ['-e', 'process.stderr.write("bad things"); process.exit(3)']),
        ).rejects.toThrow(`Command failed: ${node} -e process.stderr.write("bad things"); process.exit(3)\nbad things`);
    });

    it('joins the arguments into the command when a shell is requested', async () => {
        const output = await runCommand('echo', ['hello', 'shell'], { shell: true });

        expect(output).toBe('hello shell');
        expect(spawn).toHaveBeenLastCalledWith('echo hello shell', [], {
            shell: true,
            stdio: ['inherit', 'pipe', 'pipe'],
        });
    });

    it('runs a shell command without arguments', async () => {
        const output = await runCommand('echo shell-only', [], { shell: true });

        expect(output).toBe('shell-only');
        expect(spawn).toHaveBeenLastCalledWith('echo shell-only', [], expect.objectContaining({ shell: true }));
    });

    it('names a failing command without arguments as is', async () => {
        await expect(runCommand('exit 2', [], { shell: true })).rejects.toThrow('Command failed: exit 2\n');
    });

    it('uses a shell by default on Windows', async () => {
        Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
        spawn.mockImplementationOnce(() => fakeChild(0, ' done '));

        const output = await runCommand('yarn', ['install', '--silent']);

        expect(output).toBe('done');
        expect(spawn).toHaveBeenLastCalledWith('yarn install --silent', [], {
            stdio: ['inherit', 'pipe', 'pipe'],
            shell: true,
        });
    });

    it('keeps an argument with spaces and shell characters as one argument', async () => {
        const output = await runCommand('printf', ['%s|', 'my theme', "it's; rm -rf ~", '$HOME', 'plain'], { shell: true });

        expect(output).toBe("my theme|it's; rm -rf ~|$HOME|plain|");
    });

    it('quotes arguments with spaces for cmd.exe on Windows', async () => {
        Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
        spawn.mockImplementationOnce(() => fakeChild(0));

        await runCommand('git', ['clone', 'https://github.com/sitepack-io/sitepack-theme-skeleton.git', 'C:\\Themes\\My Theme']);

        expect(spawn).toHaveBeenLastCalledWith(
            'git clone https://github.com/sitepack-io/sitepack-theme-skeleton.git "C:\\Themes\\My Theme"',
            [],
            expect.objectContaining({ shell: true }),
        );
    });

    it('rejects with a clear message when the command cannot be started', async () => {
        await expect(runCommand('sitepack-no-such-command', ['--version'])).rejects.toThrow(
            /^Could not run sitepack-no-such-command: spawn sitepack-no-such-command ENOENT/,
        );
    });

    it('lets an explicit shell option win on Windows', async () => {
        Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
        spawn.mockImplementationOnce(() => fakeChild(0, 'ok'));

        await runCommand('git', ['status'], { shell: false });

        expect(spawn).toHaveBeenLastCalledWith('git', ['status'], {
            shell: false,
            stdio: ['inherit', 'pipe', 'pipe'],
        });
    });
});

describe('quoteShellArgument', () => {
    it.each([
        ['plain', false, 'plain'],
        ['https://example.com/a.git', false, 'https://example.com/a.git'],
        ['my theme', false, "'my theme'"],
        ["it's", false, "'it'\\''s'"],
        ['', false, "''"],
        ['my theme', true, '"my theme"'],
        ['say "hi"', true, '"say \\"hi\\""'],
        ['C:\\dir with space\\', true, '"C:\\dir with space\\\\"'],
        ['a\\"b c', true, '"a\\\\\\"b c"'],
    ])('quotes %j (windows: %s) as %s', (argument, windows, expected) => {
        expect(quoteShellArgument(argument, windows)).toBe(expected);
    });
});
