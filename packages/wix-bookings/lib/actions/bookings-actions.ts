import { makeJayQuery, makeJayAction, ActionError } from '@jay-framework/fullstack-component';
import { WIX_BOOKINGS_SERVICE } from '../services/wix-bookings-service-marker.js';
import {
    WIX_BOOKINGS_PARTICIPANT_FORM_SERVICE,
    type ParticipantFormService,
} from '../services/participant-form-service-marker.js';

export const listServices = makeJayQuery('wixBookings.listServices')
    .withServices(WIX_BOOKINGS_SERVICE)
    .withCaching({ maxAge: 300 })
    .withHandler(async (_input: Record<string, never>, bookings) => {
        const services = await bookings.listServices();
        return { services };
    });

export const listSlots = makeJayQuery('wixBookings.listSlots')
    .withServices(WIX_BOOKINGS_SERVICE)
    .withHandler(
        async (
            input: {
                serviceId: string;
                serviceType: 'APPOINTMENT' | 'CLASS';
                timezone?: string;
                windowDays?: number;
            },
            bookings,
        ) => {
            const slots = await bookings.listSlots(input);
            return { slots };
        },
    );

export const createBooking = makeJayAction('wixBookings.createBooking')
    .withServices(WIX_BOOKINGS_SERVICE)
    .withHandler(
        async (
            input: {
                serviceId: string;
                serviceType: 'APPOINTMENT' | 'CLASS';
                slot: {
                    localStartDate: string;
                    localEndDate: string;
                    scheduleId?: string;
                    eventId?: string;
                };
                formValues: Record<string, string>;
                timezone: string;
                siteOrigin: string;
                paymentPreference?: 'ONLINE' | 'OFFLINE';
            },
            bookings,
        ) => bookings.createBooking(input),
    );

/** The participant form of a visible booking service, resolved on the server (DL#58). */
export const getParticipantForm = makeJayQuery('wixBookings.getParticipantForm')
    .withServices(WIX_BOOKINGS_PARTICIPANT_FORM_SERVICE)
    .withCaching({ maxAge: 300 })
    .withHandler(async (input: { serviceId?: string }, participantForms) => {
        const serviceId = requireServiceId(input.serviceId);
        const fields = await loadFieldsOrUnavailable(participantForms, serviceId);
        if (!fields) {
            throw new ActionError('SERVICE_NOT_FOUND', 'This booking service is not available.');
        }
        return { fields };
    });

const GUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function requireServiceId(serviceId: string | undefined): string {
    const trimmed = serviceId?.trim() ?? '';
    if (!GUID_PATTERN.test(trimmed)) {
        throw new ActionError('INVALID_INPUT', 'serviceId must be a booking service id.');
    }
    return trimmed;
}

/** Any lookup failure becomes one generic error; the cause stays in the server log only. */
async function loadFieldsOrUnavailable(
    participantForms: ParticipantFormService,
    serviceId: string,
) {
    try {
        return await participantForms.getParticipantFields(serviceId);
    } catch (error) {
        console.error(
            '[wix-bookings] getParticipantForm: participant form could not be loaded',
            error,
        );
        throw new ActionError('FORM_UNAVAILABLE', 'Participant form is not available.');
    }
}
