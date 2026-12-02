import { createJayService } from '@jay-framework/fullstack-component';
import type { FormFieldSummaryView } from '@jay-framework/wix-forms';

/**
 * Server-only lookup of a booking service's participant form (DL#58).
 * Kept apart from the resolver so the client import graph (actions) never pulls it in.
 */
export interface ParticipantFormService {
    /** undefined = not a visible service; [] = default form; rejects (plain Error) on Wix failure or empty summary. */
    getParticipantFields(serviceId: string): Promise<FormFieldSummaryView[] | undefined>;
}

export const WIX_BOOKINGS_PARTICIPANT_FORM_SERVICE = createJayService<ParticipantFormService>(
    'WixBookingsParticipantForm',
);
