import { vi } from 'vitest';

/**
 * Shared action mocks for the stubbed command modules in tests/cli.test.js,
 * keyed by command name. A test can make a command fail with
 * `stubActions['logout'].mockRejectedValueOnce(error)`.
 */
export const stubActions = {};

/**
 * Builds a module factory result for vi.mock: a default export that registers
 * one command per name on the program, each running its own mock action.
 *
 * @param {...string} names
 * @returns {{ default: (program: import('commander').Command) => void }}
 */
export function stubCommandModule(...names) {
    return {
        default: (program) => {
            for (const name of names) {
                stubActions[name] ??= vi.fn().mockResolvedValue(undefined);
                program.command(name).action((...args) => stubActions[name](...args));
            }
        },
    };
}
