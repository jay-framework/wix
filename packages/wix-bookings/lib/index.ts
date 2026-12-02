/**
 * Server entry — setup, service registration, and re-exports for tooling.
 */
export { init } from './init.js';
// setup handler (setupWixBookings/setup) is tools-time — moved to ./tools (DL#179).
export { bookingFlow } from './components/booking-flow.js';
export {
    listServices,
    listSlots,
    createBooking,
    getParticipantForm,
} from './actions/bookings-actions.js';
export {
    provideWixBookingsService,
    WIX_BOOKINGS_SERVICE,
    type WixBookingsService,
} from './services/wix-bookings-service.js';
export {
    WIX_BOOKINGS_PARTICIPANT_FORM_SERVICE,
    type ParticipantFormService,
} from './services/participant-form-service-marker.js';
export type {
    BookingServiceView,
    BookingSlotView,
    BookingFormFieldView,
    CreateBookingOutcome,
} from './types.js';
export {
    WIX_BOOKINGS_CONTEXT,
    canBookOnline,
    createWixBookingsContext,
    type BookingFeatures,
    type BookingStep,
    type TimeSlot,
    type TimeSlotsQuery,
    type WixBookingsContext,
} from './contexts/wix-bookings-context.js';
