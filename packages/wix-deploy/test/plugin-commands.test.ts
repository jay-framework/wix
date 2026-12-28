import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import yaml from 'js-yaml';

const packageRoot = path.resolve(import.meta.dirname, '..');
const read = (file: string) => fs.readFileSync(path.join(packageRoot, file), 'utf8');

interface CommandFile {
    name: string;
    inputSchema?: Record<string, string>;
}

const plugin = yaml.load(read('plugin.yaml')) as { commands: { name: string; command: string }[] };
const packageJson = JSON.parse(read('package.json')) as {
    files: string[];
    exports: Record<string, unknown>;
};

/**
 * jay-stack-cli reads a command's flags from `<package root>/<command>`. When that file is missing
 * it says nothing and drops every flag, so `deploy --dry-run` ran a real deploy.
 */
describe.each(plugin.commands)('command $name', ({ name, command }) => {
    it('has its definition file where jay-stack-cli reads it', () => {
        const definition = yaml.load(read(command)) as CommandFile;
        expect(definition.name).toEqual(name);
    });

    it('ships the same file in the published package', () => {
        expect(packageJson.exports[`./${command}`]).toEqual(`./${command}`);
        expect(packageJson.files).toContain(command.split('/')[0]);
    });
});

it.each(['deploy', 'upload-backend', 'deploy-baas'])('%s accepts --dry-run', (name) => {
    const { command } = plugin.commands.find((c) => c.name === name)!;
    const definition = yaml.load(read(command)) as CommandFile;
    expect(definition.inputSchema).toHaveProperty(['dryRun?'], 'boolean');
});
