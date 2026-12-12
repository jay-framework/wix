// @vitest-environment node

/**
 * Regression test for DL #70 — CDN content types for well-known files.
 *
 * Bug: deploy-baas declared each frontend file's content type from its own 7-extension map, and
 * the Wix CDN serves exactly what is declared. /.well-known/api-catalog (no extension), SKILL.md
 * and skill .tar.gz archives were all served as application/octet-stream.
 * Found in: design-log/70 - cdn content types for well-known files.md
 * Expected: collectFiles keeps dot-directories and declares Jay's staticContentType per site path.
 */

import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { collectFiles } from '../lib/commands/deploy-baas.js';

const FIXTURES = new URL('./fixtures/cdn-content-types/', import.meta.url);

describe('collectFiles — CDN static file metadata (DL #70)', () => {
    it('declares Jay static content types, including .well-known files', async () => {
        const expected = JSON.parse(
            await readFile(new URL('expected-content-types.json', FIXTURES), 'utf8'),
        );
        const files = collectFiles(fileURLToPath(new URL('frontend', FIXTURES)));
        const contentTypes = Object.fromEntries(
            files.map((f) => [f.path, f.contentType]).sort(([a], [b]) => a.localeCompare(b)),
        );
        expect(contentTypes).toEqual(expected);
    });
});
