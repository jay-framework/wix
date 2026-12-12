import type { WixClient } from '@wix/sdk';
import { wixFetch } from '@jay-framework/wix-server-client/client';
import { SERVICES_PAGE_SIZE } from '../constants.js';
import type { ServiceForm } from '../utils/format.js';
import { requireServiceId } from '../utils/service-id.js';

export interface RawBookingService {
    _id?: string;
    id?: string;
    name?: string;
    type?: string;
    description?: string;
    hidden?: boolean;
    payment?: {
        fixed?: { price?: { currency?: string; value?: string } };
        options?: { online?: boolean; inPerson?: boolean };
    };
    schedule?: {
        availabilityConstraints?: { sessionDurations?: number[] };
    };
    form?: ServiceForm;
}

export interface QueryServicesResponse {
    services?: RawBookingService[];
}

export async function queryBookingServices(
    client: WixClient,
    bookingAppId: string,
): Promise<RawBookingService[]> {
    const allServices: RawBookingService[] = [];
    let offset = 0;
    let hasMorePages = true;

    while (hasMorePages) {
        const result = await wixFetch<QueryServicesResponse>(
            client,
            '/bookings/v2/services/query',
            {
                method: 'POST',
                body: {
                    query: {
                        filter: { appId: bookingAppId },
                        paging: { limit: SERVICES_PAGE_SIZE, offset },
                    },
                    conditionalFields: ['STAFF_MEMBER_DETAILS'],
                },
            },
        );

        const batch = result.services ?? [];
        allServices.push(...batch);

        hasMorePages = batch.length >= SERVICES_PAGE_SIZE;
        if (hasMorePages) {
            offset += SERVICES_PAGE_SIZE;
        }
    }

    return allServices;
}

export async function getBookingServiceById(
    client: WixClient,
    serviceId: string,
): Promise<RawBookingService | undefined> {
    const result = await wixFetch<QueryServicesResponse>(client, '/bookings/v2/services/query', {
        method: 'POST',
        body: {
            query: {
                filter: { _id: serviceId },
                paging: { limit: 1 },
            },
        },
    });
    return result.services?.[0];
}

/**
 * The services the site lists (DL #60): the configured booking app's, and not hidden. The appId
 * half of the rule is in each query's filter, so the predicate checks only `hidden`.
 * Warning: a caller whose query does not filter by `appId` would treat another app's services as listed.
 */
export function isListedService(service: RawBookingService): boolean {
    return !service.hidden;
}

/**
 * A listed service by id, or undefined when it is missing, hidden or another app's (DL #60).
 * Throws ActionError INVALID_INPUT for a non-GUID id before any Wix call (DL #51 Q15).
 */
export async function getListedServiceById(
    client: WixClient,
    serviceId: unknown,
    bookingAppId: string,
): Promise<RawBookingService | undefined> {
    const canonicalId = requireServiceId(serviceId);
    const result = await wixFetch<QueryServicesResponse>(client, '/bookings/v2/services/query', {
        method: 'POST',
        body: {
            query: {
                filter: { _id: canonicalId, appId: bookingAppId },
                paging: { limit: 1 },
            },
        },
    });
    const service = result.services?.[0];
    return service && isListedService(service) ? service : undefined;
}
