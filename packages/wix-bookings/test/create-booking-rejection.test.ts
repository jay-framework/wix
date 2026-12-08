// @vitest-environment node

/**
 * Bug: a Wix refusal of Create Booking (seen live: HTTP 428 for a listed service paired with a
 * hidden service's scheduleId) reached the caller as HTTP 500 INTERNAL_ERROR with the raw
 * "Wix API 428: …" text, and the server logged nothing.
 * Found in: DL #60 Implementation Results, follow-up (a); designed in DL #64.
 * Expected: ActionError BOOKING_REJECTED (jay → 422) with fixed visitor text, one log line with
 * the Wix status and code only. Actual: the WixApiError was rethrown unchanged.
 */

import { readFileSync } from 'node:fs';
import { QA_SERVICE_ID } from './support/service-ids.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@jay-framework/stack-server-runtime', () => ({
    registerService: vi.fn(),
}));
vi.mock('../lib/wix-apis/create-booking.js', () => ({ createBookingRecord: vi.fn() }));
vi.mock('../lib/wix-apis/create-booking-cart.js', () => ({ createBookingCart: vi.fn() }));
vi.mock('../lib/wix-apis/calculate-cart.js', () => ({ calculateBookingCart: vi.fn() }));
vi.mock('../lib/wix-apis/place-order.js', () => ({ placeBookingOrder: vi.fn() }));
vi.mock('../lib/wix-apis/query-services.js', async (importActual) => ({
    ...(await importActual<typeof import('../lib/wix-apis/query-services.js')>()),
    getBookingServiceById: vi.fn(),
    getListedServiceById: vi.fn(),
}));

import type { RawForm } from '@jay-framework/wix-forms';
import { ActionError } from '@jay-framework/fullstack-component';
import { WixApiError } from '@jay-framework/wix-server-client/client';
import { createBookingRecord } from '../lib/wix-apis/create-booking.js';
import { createBookingCart } from '../lib/wix-apis/create-booking-cart.js';
import { getBookingServiceById, getListedServiceById } from '../lib/wix-apis/query-services.js';
import {
    createUncheckedBooking,
    createWixBookingsService,
} from '../lib/services/create-wix-bookings-service.js';
import { BOOKING_REJECTED_MESSAGE } from '../lib/utils/booking-outcome.js';
import type { CreateBookingInput } from '../lib/types.js';
import { formsReturning, QA_FORM_ID, rawFormFixture } from './support/form-kinds.js';

const REJECTION_LOG_LABEL = '[wix-bookings] Wix rejected Create Booking';
const BOOKINGS_PATH = '/bookings/v2/bookings';
const VISITOR_EMAIL = 'qa+dl64@example.com';

const config = {
    bookingAppId: 'booking-app-1',
    staffResourceTypeId: '',
    slotWindowDays: 14,
    postCheckoutUrl: '/book',
};

const mockCreateBookingRecord = vi.mocked(createBookingRecord);
let consoleError: ReturnType<typeof vi.spyOn>;

function bookingInput(): CreateBookingInput {
    return {
        serviceId: QA_SERVICE_ID,
        serviceType: 'APPOINTMENT',
        slot: {
            localStartDate: '2026-11-20T10:00:00',
            localEndDate: '2026-11-20T10:30:00',
            scheduleId: 'sched-of-another-service',
        },
        formValues: {
            first_name: 'QA',
            last_name: 'Visitor',
            email: VISITOR_EMAIL,
        },
        timezone: 'Asia/Jerusalem',
        siteOrigin: 'http://localhost:3000',
    };
}

/** A Wix error envelope whose message echoes a submitted value, as Wix messages can. */
function wixRejection(status: number, wixCode = 'SOME_WIX_CODE'): WixApiError {
    const body = {
        message: `Booking refused for ${VISITOR_EMAIL}`,
        details: { applicationError: { code: wixCode, description: `bad ${VISITOR_EMAIL}` } },
    };
    return new WixApiError(status, BOOKINGS_PATH, JSON.stringify(body));
}

/** A real Create Booking 400 that carries located form violations (DL #52 LB0 capture). */
function formViolations400(): WixApiError {
    const url = new URL(
        '../../wix-forms/test/fixtures/address/create-booking-400-il-addressline-only.json',
        import.meta.url,
    );
    const { body } = JSON.parse(readFileSync(url, 'utf8'));
    return new WixApiError(400, BOOKINGS_PATH, JSON.stringify(body));
}

/** The QA booking form with its address optional, so valid values reach Create Booking. */
function bookingFormWithOptionalAddress(): RawForm {
    const form = rawFormFixture('booking-form');
    form.formFields!.find(
        (field) => field.inputOptions?.target === 'address',
    )!.inputOptions!.required = false;
    return form;
}

function bookOnServer() {
    vi.mocked(getListedServiceById).mockResolvedValue({
        form: { id: QA_FORM_ID },
        payment: { options: { online: false, inPerson: true } },
    });
    return createWixBookingsService({} as never, config).createBooking(
        bookingInput(),
        formsReturning(bookingFormWithOptionalAddress()),
    );
}

function bookInBrowser() {
    vi.mocked(getBookingServiceById).mockResolvedValue(undefined);
    return createUncheckedBooking({} as never, config)(bookingInput());
}

function rejectionLogCalls() {
    return consoleError.mock.calls.filter(([label]) => label === REJECTION_LOG_LABEL);
}

beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
    vi.restoreAllMocks();
});

describe('createBooking: Wix rejections (DL #64)', () => {
    it('turns a Wix 428 into a BOOKING_REJECTED ActionError and logs status and Wix code only', async () => {
        mockCreateBookingRecord.mockRejectedValue(wixRejection(428));

        const call = bookOnServer();

        await expect(call).rejects.toBeInstanceOf(ActionError);
        await expect(call).rejects.toMatchObject({
            name: 'ActionError',
            code: 'BOOKING_REJECTED',
            message: BOOKING_REJECTED_MESSAGE,
        });
        expect(rejectionLogCalls()).toEqual([
            [REJECTION_LOG_LABEL, { status: 428, wixCode: 'SOME_WIX_CODE' }],
        ]);
        expect(JSON.stringify(consoleError.mock.calls)).not.toContain(VISITOR_EMAIL);
        expect(createBookingCart).not.toHaveBeenCalled();
    });

    it.each([400, 404, 409])(
        'maps Wix %i without form violations to BOOKING_REJECTED',
        async (status) => {
            mockCreateBookingRecord.mockRejectedValue(wixRejection(status));

            await expect(bookOnServer()).rejects.toMatchObject({ code: 'BOOKING_REJECTED' });
            expect(rejectionLogCalls()).toHaveLength(1);
        },
    );

    it('logs an undefined Wix code when the response body is not JSON', async () => {
        mockCreateBookingRecord.mockRejectedValue(new WixApiError(428, BOOKINGS_PATH, '<html>'));

        await expect(bookOnServer()).rejects.toMatchObject({ code: 'BOOKING_REJECTED' });
        expect(rejectionLogCalls()).toEqual([
            [REJECTION_LOG_LABEL, { status: 428, wixCode: undefined }],
        ]);
    });

    it.each([401, 403, 429, 500])(
        'rethrows Wix %i unchanged, without the rejection log',
        async (status) => {
            const wixError = wixRejection(status);
            mockCreateBookingRecord.mockRejectedValue(wixError);

            await expect(bookOnServer()).rejects.toBe(wixError);
            expect(rejectionLogCalls()).toEqual([]);
        },
    );

    it('still returns invalid for a 400 with located form violations on the server path', async () => {
        mockCreateBookingRecord.mockRejectedValue(formViolations400());

        await expect(bookOnServer()).resolves.toMatchObject({ outcome: 'invalid' });
        expect(rejectionLogCalls()).toEqual([]);
    });

    it('browser path: rethrows a 400 with form violations unchanged, never BOOKING_REJECTED', async () => {
        const wixError = formViolations400();
        mockCreateBookingRecord.mockRejectedValue(wixError);

        await expect(bookInBrowser()).rejects.toBe(wixError);
        expect(rejectionLogCalls()).toEqual([]);
    });

    it('browser path: maps a Wix 428 to BOOKING_REJECTED', async () => {
        mockCreateBookingRecord.mockRejectedValue(wixRejection(428));

        await expect(bookInBrowser()).rejects.toMatchObject({ code: 'BOOKING_REJECTED' });
    });
});
