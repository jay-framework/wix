// @vitest-environment node

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import yaml from 'js-yaml';

const packageRoot = join(__dirname, '..');
const packageJson = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'));
const plugin = yaml.load(readFileSync(join(packageRoot, 'plugin.yaml'), 'utf8')) as {
    actions?: { action?: string }[];
};
const actionFiles = (plugin.actions ?? []).map((entry) => entry.action).filter(Boolean) as string[];

/**
 * Bug: get-participant-form.jay-action was referenced by plugin.yaml but not exported by package.json,
 * so the dev server logged "[Actions] Could not resolve .jay-action file" for it.
 * Found in: Design Log #58 live QA.
 * Expected: every plugin.yaml action file is exported from dist/actions and copied there by the build.
 */
describe('plugin.yaml action files', () => {
    it.each(actionFiles)('should export %s from dist/actions', (actionFile) => {
        expect(packageJson.exports[`./${actionFile}`]).toBe(`./dist/actions/${actionFile}`);
    });

    it('should have the build copy every lib action file to dist/actions', () => {
        expect(packageJson.scripts['build:copy-contract']).toContain(
            'cp lib/actions/*.jay-action dist/actions/',
        );
    });
});
