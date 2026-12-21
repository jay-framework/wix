import { makeJayInit } from '@jay-framework/fullstack-component';
import { loadConfig, resolveCliToken } from './config-loader.js';
import { provideWixClientService } from './wix-client-service';
import { provideWixClientContext } from './wix-client-context';

// ============================================================================
// Plugin Initialization
// ============================================================================

export const init = makeJayInit()
    .withServer(async () => {
        console.log('[wix-server-client] Initializing Wix client configuration...');

        const loaded = loadConfig();
        // No token in the file or WIX_TOKEN: the developer's Wix CLI login, once per run (DL #72)
        const config = await resolveCliToken(loaded, process.cwd());
        if (config !== loaded && config.auth.kind === 'userToken') {
            console.log(
                `[wix-server-client] Using the Wix CLI login for site ${config.auth.userToken.siteId} (restart the dev server if Wix calls start failing with 401)`,
            );
        }
        provideWixClientService(config);

        return {
            oauthClientId: config.oauth.clientId,
        };
    })
    .withClient(async (data) => {
        // data is typed as WixClientInitData!
        console.log('[wix-server-client] Initializing client-side Wix client...');

        const { oauthClientId } = data;

        await provideWixClientContext(oauthClientId);

        console.log('[wix-server-client] Client initialization complete');
    });
