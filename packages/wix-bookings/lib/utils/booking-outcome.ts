/**
 * Booking-flow outcomes as contract variants plus English default text (DL#46).
 * Pages branch on the variant for their own copy; the message is only a default.
 */

import {
    BookingFailure,
    BookingState,
    ServicesFailure,
} from '../contracts/booking-flow.jay-contract';

export interface Outcome<Failure> {
    failure: Failure;
    message: string;
}

export function describeServicesError(error: unknown): Outcome<ServicesFailure> {
    const rawMessage = error instanceof Error ? error.message : '';
    if (rawMessage.includes('403')) {
        return {
            failure: ServicesFailure.PERMISSION,
            message:
                'Bookings API access denied. Add Wix Bookings permission to your API key in the Wix dashboard.',
        };
    }
    return {
        failure: ServicesFailure.UNKNOWN,
        message: rawMessage || 'Could not load booking services.',
    };
}

/** FORM_UNAVAILABLE's one visitor text (DL #52 Q3), on the server outcome and the page alike. */
export const FORM_UNAVAILABLE_MESSAGE =
    'Could not load the participant form. Please try again later.';

/** A service id the site does not list: missing, hidden or another app's alike (DL #60 Q1). */
export const SERVICE_NOT_FOUND_MESSAGE = 'Booking service not found.';

/** A Wix Create Booking refusal (DL #64), e.g. a slot of another service: no API text for the visitor. */
export const BOOKING_REJECTED_MESSAGE =
    'This time slot could not be booked. Please choose another time and try again.';

/** Wix rate limiting (429) is transient; the visitor sees no API text. */
const RATE_LIMITED_MESSAGE = 'Booking is busy right now. Please wait a minute and try again.';

/**
 * A 429 on an eCommerce call (cart, place-order, checkout) comes after createBooking succeeded:
 * the booking exists, so "try again" would create a second one.
 */
const RATE_LIMITED_AFTER_BOOKING_MESSAGE =
    "Your booking was received, but we couldn't open payment. Please check your email before booking again.";

export function describeBookingError(error: unknown): Outcome<BookingFailure> {
    const rawMessage = error instanceof Error ? error.message : '';
    if (rawMessage.includes('/ecom/v2/carts') && rawMessage.includes('403')) {
        return {
            failure: BookingFailure.CHECKOUT_PERMISSION,
            message:
                'Checkout API access denied. Add Wix eCommerce (carts/checkout) permission to your API key in the Wix dashboard.',
        };
    }
    if (rawMessage.includes('redirect-session') && rawMessage.includes('400')) {
        return {
            failure: BookingFailure.CHECKOUT_REDIRECT_REJECTED,
            message:
                'Checkout redirect rejected. In Wix Dashboard → Headless Settings → your client → Allowed redirect domains, add localhost:3000 for local dev (or your deployed domain).',
        };
    }
    if (rawMessage.includes('get-checkout-url')) {
        return {
            failure: BookingFailure.SITE_NOT_PUBLISHED,
            message:
                'Could not open Wix checkout. Publish your Wix site (hosted checkout requires a published site).',
        };
    }
    if (rawMessage.startsWith('Wix API 429')) {
        const message = rawMessage.includes('/ecom/')
            ? RATE_LIMITED_AFTER_BOOKING_MESSAGE
            : RATE_LIMITED_MESSAGE;
        return { failure: BookingFailure.UNKNOWN, message };
    }
    return {
        failure: BookingFailure.UNKNOWN,
        message: rawMessage || 'Booking failed. Please try again.',
    };
}

/** DL #51: the default text for FORM_UNSUPPORTED — the site, not the visitor, must change. */
export function describeUnsupportedForm(labels: string[]): string {
    return `This booking form has a required field this site cannot show yet: ${labels.join(', ')}. Booking is disabled until the site is updated.`;
}

export function bookingStateOf(state: {
    isBooking: boolean;
    isConfirmed: boolean;
    failure: BookingFailure;
}): BookingState {
    if (state.failure !== BookingFailure.NONE) return BookingState.FAILED;
    if (state.isBooking) return BookingState.BOOKING;
    if (state.isConfirmed) return BookingState.CONFIRMED;
    return BookingState.IDLE;
}
