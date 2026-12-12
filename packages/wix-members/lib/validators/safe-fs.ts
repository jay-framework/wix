import * as fs from 'node:fs';

/**
 * A validator must never throw, so every file-system read here treats an entry it cannot
 * read (missing, a directory where a file was expected, a file where a directory was
 * expected, no permission, a broken symlink) as absent.
 */
export function readTextOrUndefined(file: string): string | undefined {
    return orUndefined(() => fs.readFileSync(file, 'utf8'));
}

export function readDirEntries(dir: string): fs.Dirent[] {
    return orUndefined(() => fs.readdirSync(dir, { withFileTypes: true })) ?? [];
}

export function modifiedTimeOrUndefined(file: string): number | undefined {
    return orUndefined(() => fs.statSync(file).mtimeMs);
}

function orUndefined<T>(read: () => T): T | undefined {
    try {
        return read();
    } catch {
        return undefined;
    }
}
