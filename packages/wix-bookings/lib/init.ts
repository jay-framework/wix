import { makeJayInit } from '@jay-framework/fullstack-component';
import { getService, registerService } from '@jay-framework/stack-server-runtime';
import { WIX_CLIENT_SERVICE } from '@jay-framework/wix-server-client';
import { WIX_FORMS_SERVICE } from '@jay-framework/wix-forms';
import { loadWixBookingsConfig } from './config-loader.js';
import { provideWixBookingsService } from './services/wix-bookings-service.js';
import { createParticipantFormService } from './services/participant-form-service.js';
import { WIX_BOOKINGS_PARTICIPANT_FORM_SERVICE } from './services/participant-form-service-marker.js';
import { provideWixBookingsContext } from './contexts/wix-bookings-context.js';
import type { WixBookingsConfig } from './config-loader.js';

export const init = makeJayInit()
    .withServer(async () => {
        console.log('[wix-bookings] Initializing server-side bookings service...');
        const wixClient = getService(WIX_CLIENT_SERVICE);
        const config = loadWixBookingsConfig(process.cwd());
        provideWixBookingsService(wixClient, config);
        registerService(
            WIX_BOOKINGS_PARTICIPANT_FORM_SERVICE,
            createParticipantFormService({
                wixClient,
                config,
                formsService: getService(WIX_FORMS_SERVICE),
            }),
        );
        console.log(`[wix-bookings] Booking app ID: ${config.bookingAppId}`);
        console.log('[wix-bookings] Server initialization complete');
        return { config };
    })
    .withClient(async ({ config }: { config: WixBookingsConfig }) => {
        // Bookings with the visitor's own Wix client, for pages served without a Jay server (static export).
        provideWixBookingsContext(config);
    });
