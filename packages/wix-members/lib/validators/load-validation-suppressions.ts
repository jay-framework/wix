import * as path from 'node:path';
import yaml from 'js-yaml';
import { PLUGIN_KEY } from './credential-rules';
import { readTextOrUndefined } from './safe-fs';

const DEFAULT_PAGES_BASE = 'src/pages';

export interface JayConfigForCredentials {
    /** `validations.wix-members` from `.jay`, or `{}`. */
    suppressions: Record<string, unknown>;
    /** Absolute pages dir: `.jay` `devServer.pagesBase`, else `<projectRoot>/src/pages`. */
    pagesDir: string;
}

export function loadJayConfigForCredentials(projectRoot: string): JayConfigForCredentials {
    const config = readJayConfig(projectRoot);
    const pagesBase = config?.devServer?.pagesBase;
    return {
        suppressions: config?.validations?.[PLUGIN_KEY] ?? {},
        pagesDir: path.resolve(
            projectRoot,
            typeof pagesBase === 'string' ? pagesBase : DEFAULT_PAGES_BASE,
        ),
    };
}

function readJayConfig(projectRoot: string): any {
    const text = readTextOrUndefined(path.join(projectRoot, '.jay'));
    if (text === undefined) return undefined;
    const parsed = parseYamlOrUndefined(text);
    return parsed && typeof parsed === 'object' ? parsed : undefined;
}

/** Jay core only warns on a malformed `.jay`; a validator must never throw, so treat it as absent. */
function parseYamlOrUndefined(text: string): unknown {
    try {
        return yaml.load(text);
    } catch {
        return undefined;
    }
}
