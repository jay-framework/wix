/**
 * Publishing needs a lasting Wix credential (DL #72 D8). `config/.wix.yaml` is bundled into the BaaS
 * entry, and a `userTokenStrategy` is for local development: a Wix user token expires, and without
 * one the server would try the developer's Wix CLI login.
 */

import { loadConfigFrom, type WixConfig } from '@jay-framework/wix-server-client';

const NEEDED =
    'Publishing needs a lasting Wix credential in config/.wix.yaml: appStrategy (run: jay-stack-cli setup --interactive) or apiKeyStrategy.';

/** Why `configPath` cannot be published, or undefined when it has an app or API-key strategy. */
export function publishCredentialsError(configPath: string): string | undefined {
    let config: WixConfig;
    try {
        config = loadConfigFrom(configPath);
    } catch (error) {
        return `${NEEDED} It could not be read: ${error instanceof Error ? error.message : String(error)}`;
    }
    switch (config.auth.kind) {
        case 'app':
        case 'apiKey':
            return undefined;
        case 'userToken':
            return `${NEEDED} It has userTokenStrategy, a Wix user token for local development only.`;
        case 'visitor':
            return `${NEEDED} It has only oauthStrategy (visitor access), which cannot read the deploy collection.`;
    }
}
