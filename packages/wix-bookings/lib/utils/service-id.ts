import { ActionError } from '@jay-framework/fullstack-component';

/**
 * The one canonical booking-service id (DL #60). Every service id that reaches a Wix query filter
 * goes through here, so a crafted value (an object, a filter operator) never widens the query.
 */

// No `m` flag: `$` must not match before a trailing newline.
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const INVALID_SERVICE_ID_MESSAGE = 'Service ID is not a valid service id.';

/** The lowercase GUID form of a service id; undefined when `raw` is not a GUID string. */
export function canonicalServiceId(raw: unknown): string | undefined {
    if (typeof raw !== 'string') return undefined;
    const trimmed = raw.trim();
    return GUID.test(trimmed) ? trimmed.toLowerCase() : undefined;
}

/** The canonical service id; throws ActionError INVALID_INPUT (HTTP 422) when it is not one. */
export function requireServiceId(raw: unknown): string {
    const serviceId = canonicalServiceId(raw);
    if (!serviceId) throw new ActionError('INVALID_INPUT', INVALID_SERVICE_ID_MESSAGE);
    return serviceId;
}
