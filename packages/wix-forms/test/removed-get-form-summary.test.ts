// @vitest-environment node

import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import yaml from 'js-yaml';

vi.mock('@jay-framework/stack-server-runtime', () => ({
    registerService: vi.fn(),
    hasService: vi.fn(() => false),
    getService: vi.fn(),
}));

import * as serverEntry from '../lib/index.js';
import * as clientEntry from '../lib/index.client.js';
import { provideWixFormsService } from '../lib/services/wix-forms-service.js';

const REMOVED_EXPORTS = ['getFormSummary', 'validateFormSummaryField', 'toPostedSummaryValues'];

function readPackageFile(name: string): string {
    return readFileSync(new URL(`../${name}`, import.meta.url), 'utf-8');
}

/**
 * DL #67: the deprecated public `wixForms.getFormSummary` (DL #51) and the Summary helpers only it
 * used are removed. Expected: no export, no plugin action, no package export, no service method.
 */
describe('removed getFormSummary (DL #67)', () => {
    it.each(REMOVED_EXPORTS)('should not export %s from either entry', (name) => {
        expect(name in serverEntry).toBe(false);
        expect(name in clientEntry).toBe(false);
    });

    it('should not register a getFormSummary action in plugin.yaml', () => {
        const plugin = yaml.load(readPackageFile('plugin.yaml')) as {
            actions: { name: string }[];
        };
        expect(plugin.actions.map((action) => action.name)).not.toContain('getFormSummary');
    });

    it('should not export the get-form-summary action file', () => {
        const pkg = JSON.parse(readPackageFile('package.json')) as {
            exports: Record<string, unknown>;
        };
        expect(Object.keys(pkg.exports)).not.toContain('./get-form-summary.jay-action');
    });

    it('should not offer getFormSummaryFields on the forms service', () => {
        const service = provideWixFormsService({} as Parameters<typeof provideWixFormsService>[0], {
            namespace: 'wix.form_app.form',
            formIds: [],
            include: 'enabled',
        });
        expect('getFormSummaryFields' in service).toBe(false);
    });
});
