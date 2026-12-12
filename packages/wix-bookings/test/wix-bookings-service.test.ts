// @vitest-environment node

import { SERVICE_ID } from './support/service-ids.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@jay-framework/stack-server-runtime', () => ({
    registerService: vi.fn(),
}));

vi.mock('../lib/wix-apis/create-booking.js', () => ({
    createBookingRecord: vi.fn(),
}));
vi.mock('../lib/wix-apis/create-booking-cart.js', () => ({
    createBookingCart: vi.fn(),
}));
vi.mock('../lib/wix-apis/calculate-cart.js', () => ({
    calculateBookingCart: vi.fn(),
}));
vi.mock('../lib/wix-apis/place-order.js', () => ({
    placeBookingOrder: vi.fn(),
}));
vi.mock('../lib/wix-apis/create-redirect-session.js', () => ({
    createBookingRedirectSession: vi.fn(),
}));
vi.mock('../lib/wix-apis/get-checkout-url.js', () => ({
    getBookingCheckoutUrl: vi.fn(),
}));
vi.mock('@jay-framework/wix-server-client/client', async (importActual) => ({
    ...(await importActual<typeof import('@jay-framework/wix-server-client/client')>()),
    wixFetch: vi.fn(),
}));
vi.mock('../lib/wix-apis/query-services.js', async (importActual) => ({
    ...(await importActual<typeof import('../lib/wix-apis/query-services.js')>()),
    queryBookingServices: vi.fn(),
    getBookingServiceById: vi.fn(),
    getListedServiceById: vi.fn(),
}));
vi.mock('../lib/wix-apis/list-availability-slots.js', () => ({
    listAvailabilityTimeSlots: vi.fn(),
}));
vi.mock('../lib/wix-apis/list-event-time-slots.js', () => ({
    listEventTimeSlots: vi.fn(),
}));

import { createBookingRecord } from '../lib/wix-apis/create-booking.js';
import { createBookingCart } from '../lib/wix-apis/create-booking-cart.js';
import { calculateBookingCart } from '../lib/wix-apis/calculate-cart.js';
import { placeBookingOrder } from '../lib/wix-apis/place-order.js';
import { createBookingRedirectSession } from '../lib/wix-apis/create-redirect-session.js';
import { getBookingCheckoutUrl } from '../lib/wix-apis/get-checkout-url.js';
import { getListedServiceById } from '../lib/wix-apis/query-services.js';
import { listAvailabilityTimeSlots } from '../lib/wix-apis/list-availability-slots.js';
import { listEventTimeSlots } from '../lib/wix-apis/list-event-time-slots.js';
import { WixApiError, wixFetch } from '@jay-framework/wix-server-client/client';
import { ActionError } from '@jay-framework/fullstack-component';
import { listSlots } from '../lib/actions/bookings-actions.js';
import { provideWixBookingsService } from '../lib/services/wix-bookings-service.js';
import { formsReturning, QA_FORM_ID, rawFormFixture } from './support/form-kinds.js';

/** A participant form whose only field is an optional email: these tests cover checkout, not forms. */
function emailOnlyForms() {
    const form = rawFormFixture('booking-form');
    form.formFields = form.formFields!.filter((field) => field.inputOptions?.target === 'email');
    form.formFields[0]!.inputOptions!.required = false;
    return formsReturning(form);
}

const mockCreateBookingRecord = vi.mocked(createBookingRecord);
const mockCreateBookingCart = vi.mocked(createBookingCart);
const mockCalculateBookingCart = vi.mocked(calculateBookingCart);
const mockPlaceBookingOrder = vi.mocked(placeBookingOrder);
const mockCreateBookingRedirectSession = vi.mocked(createBookingRedirectSession);
const mockGetBookingCheckoutUrl = vi.mocked(getBookingCheckoutUrl);
const mockGetListedServiceById = vi.mocked(getListedServiceById);
const mockListAvailabilityTimeSlots = vi.mocked(listAvailabilityTimeSlots);

const mockClient = {} as Parameters<typeof provideWixBookingsService>[0];
const config = {
    bookingAppId: 'booking-app-1',
    staffResourceTypeId: 'staff-type-1',
    slotWindowDays: 14,
    postCheckoutUrl: '/book',
};

const bookingInput = {
    serviceId: SERVICE_ID,
    serviceType: 'APPOINTMENT' as const,
    slot: {
        localStartDate: '2026-08-20T10:00:00',
        localEndDate: '2026-08-20T10:30:00',
        scheduleId: 'sched-1',
    },
    formValues: { email: 'user@example.com' },
    timezone: 'Asia/Jerusalem',
    siteOrigin: 'http://localhost:3000',
};

describe('WixBookingsService.createBooking', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockGetListedServiceById.mockResolvedValue({
            form: { id: QA_FORM_ID },
            payment: { options: { online: true, inPerson: false } },
        });
        mockCreateBookingRecord.mockResolvedValue({ booking: { id: 'booking-1' } });
        mockCreateBookingCart.mockResolvedValue({ cart: { id: 'cart-1' } });
    });

    it('should place a free order when cart total is zero', async () => {
        mockCalculateBookingCart.mockResolvedValue({
            summary: { priceSummary: { total: { amount: '0' } } },
        });
        mockPlaceBookingOrder.mockResolvedValue({ orderId: 'order-1' });
        const service = provideWixBookingsService(mockClient, config);

        await expect(service.createBooking(bookingInput, emailOnlyForms())).resolves.toEqual({
            outcome: 'confirmed',
            orderId: 'order-1',
        });
        expect(mockPlaceBookingOrder).toHaveBeenCalledWith(mockClient, 'cart-1');
        expect(mockCreateBookingRedirectSession).not.toHaveBeenCalled();
    });

    it('selects any staff member of the configured staff type, and none without one (a class session names its staff)', async () => {
        mockCalculateBookingCart.mockResolvedValue({
            summary: { priceSummary: { total: { amount: '0' } } },
        });
        mockPlaceBookingOrder.mockResolvedValue({ orderId: 'order-1' });
        await provideWixBookingsService(mockClient, config).createBooking(
            bookingInput,
            emailOnlyForms(),
        );
        const slot = (call: number) =>
            (mockCreateBookingRecord.mock.calls[call][1] as any).booking.bookedEntity.slot;
        expect(slot(0).resourceSelections).toEqual([
            { resourceTypeId: 'staff-type-1', selectionMethod: 'ANY_RESOURCE' },
        ]);
        const classInput = {
            ...bookingInput,
            serviceType: 'CLASS' as const,
            slot: { ...bookingInput.slot, eventId: 'ev-1' },
        };
        await provideWixBookingsService(mockClient, {
            ...config,
            staffResourceTypeId: '',
        }).createBooking(classInput, emailOnlyForms());
        expect(slot(1).resourceSelections).toBeUndefined();
        expect(slot(1).eventId).toBe('ev-1');
    });

    it('should return a redirect URL when cart total is greater than zero', async () => {
        mockCalculateBookingCart.mockResolvedValue({
            summary: { priceSummary: { total: { amount: '50.00' } } },
        });
        mockCreateBookingRedirectSession.mockResolvedValue({
            redirectSession: { fullUrl: 'https://checkout.wix.com/session-1' },
        });
        const service = provideWixBookingsService(mockClient, config);

        await expect(service.createBooking(bookingInput, emailOnlyForms())).resolves.toEqual({
            outcome: 'redirect',
            redirectUrl: 'https://checkout.wix.com/session-1',
        });
        expect(mockCreateBookingRedirectSession).toHaveBeenCalledWith(
            mockClient,
            'cart-1',
            'http://localhost:3000/book',
        );
        expect(mockPlaceBookingOrder).not.toHaveBeenCalled();
    });

    describe('paid checkout redirect fallback', () => {
        const REDIRECT_SESSION_PATH = '/headless/v1/redirect-session';
        const CHECKOUT_URL = 'https://site.example/checkout?checkoutId=cart-1';
        let warnSpy: ReturnType<typeof vi.spyOn>;

        beforeEach(() => {
            warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
            mockCalculateBookingCart.mockResolvedValue({
                summary: { priceSummary: { total: { amount: '120' } } },
            });
            mockGetBookingCheckoutUrl.mockResolvedValue({ checkoutUrl: CHECKOUT_URL });
        });

        afterEach(() => {
            warnSpy.mockRestore();
        });

        /**
         * Bug: a paid booking failed with 500 after Wix had created it (DL #65; DL #60 finding (b)).
         * Found in: DL #65 Background — Wix intermittently answers the redirect session with 403.
         * Expected: the cart's checkout URL (`redirect`), plus one server warning.
         * Actual: the 403 WixApiError is rethrown → INTERNAL_ERROR 500, booking already exists.
         */
        it('falls back to the checkout URL when the redirect session is refused with 403', async () => {
            mockCreateBookingRedirectSession.mockRejectedValue(
                new WixApiError(403, REDIRECT_SESSION_PATH, '{"message":""}'),
            );

            await expect(
                provideWixBookingsService(mockClient, config).createBooking(
                    bookingInput,
                    emailOnlyForms(),
                ),
            ).resolves.toEqual({ outcome: 'redirect', redirectUrl: CHECKOUT_URL });
            expect(mockCreateBookingRedirectSession).toHaveBeenCalledTimes(1);
            expect(mockGetBookingCheckoutUrl).toHaveBeenCalledWith(mockClient, 'cart-1');
            expect(warnSpy).toHaveBeenCalledTimes(1);
            expect(String(warnSpy.mock.calls[0][0])).toContain(
                'Wix API 403: /headless/v1/redirect-session',
            );
        });

        /** Bug (DL #65): any other Wix refusal of the redirect session also failed a created booking. */
        it.each([429, 503])(
            'falls back to the checkout URL when the redirect session answers %i',
            async (status) => {
                mockCreateBookingRedirectSession.mockRejectedValue(
                    new WixApiError(status, REDIRECT_SESSION_PATH, ''),
                );

                await expect(
                    provideWixBookingsService(mockClient, config).createBooking(
                        bookingInput,
                        emailOnlyForms(),
                    ),
                ).resolves.toEqual({ outcome: 'redirect', redirectUrl: CHECKOUT_URL });
                expect(warnSpy).toHaveBeenCalledTimes(1);
            },
        );

        it.each([400, 404])(
            'falls back silently on %i (400 is what every site-auth call gets)',
            async (status) => {
                mockCreateBookingRedirectSession.mockRejectedValue(
                    new WixApiError(status, REDIRECT_SESSION_PATH, '{"message":"client Id ..."}'),
                );

                await expect(
                    provideWixBookingsService(mockClient, config).createBooking(
                        bookingInput,
                        emailOnlyForms(),
                    ),
                ).resolves.toEqual({ outcome: 'redirect', redirectUrl: CHECKOUT_URL });
                expect(warnSpy).not.toHaveBeenCalled();
            },
        );

        it('still throws a non-Wix error from the redirect session', async () => {
            const networkError = new TypeError('fetch failed');
            mockCreateBookingRedirectSession.mockRejectedValue(networkError);

            await expect(
                provideWixBookingsService(mockClient, config).createBooking(
                    bookingInput,
                    emailOnlyForms(),
                ),
            ).rejects.toBe(networkError);
            expect(mockGetBookingCheckoutUrl).not.toHaveBeenCalled();
        });
    });
});

describe('WixBookingsService.listSlots', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockGetListedServiceById.mockResolvedValue({ _id: SERVICE_ID });
    });

    it('should query availability using the client timezone for local date bounds', async () => {
        const fixedNow = new Date('2026-08-25T22:30:00.000Z');
        vi.useFakeTimers();
        vi.setSystemTime(fixedNow);

        mockListAvailabilityTimeSlots.mockResolvedValueOnce([]);
        const service = provideWixBookingsService(mockClient, config);

        await service.listSlots({
            serviceId: SERVICE_ID,
            serviceType: 'APPOINTMENT',
            timezone: 'Asia/Jerusalem',
        });

        expect(mockListAvailabilityTimeSlots).toHaveBeenCalledWith(
            mockClient,
            {
                serviceId: SERVICE_ID,
                fromLocalDate: '2026-08-26T01:30:00',
                toLocalDate: '2026-09-09T01:30:00',
                timeZone: 'Asia/Jerusalem',
            },
            { maxSlots: 200 },
        );

        vi.useRealTimers();
    });
});

/**
 * Bug: listSlots picked the slot API from the caller's serviceType although it had just looked the
 * service up, so a caller with a wrong or missing type silently got no slots. Found in: DL #60
 * Follow-ups, DL #66. Expected: the looked-up service's own type picks the API, with one lookup.
 * Actual (before DL #66): the caller's serviceType picks it.
 */
describe("listSlots dispatches on the looked-up service's type (DL #66)", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(wixFetch).mockReset();
        mockListAvailabilityTimeSlots.mockResolvedValue([]);
        vi.mocked(listEventTimeSlots).mockResolvedValue([]);
    });

    function listSlotsFor(serviceType?: 'APPOINTMENT' | 'CLASS') {
        return provideWixBookingsService(mockClient, config).listSlots({
            serviceId: SERVICE_ID,
            serviceType,
        });
    }

    it('uses availability slots for an appointment service even when the caller says CLASS', async () => {
        mockGetListedServiceById.mockResolvedValueOnce({ _id: SERVICE_ID });

        await listSlotsFor('CLASS');

        expect(mockListAvailabilityTimeSlots).toHaveBeenCalledTimes(1);
        expect(listEventTimeSlots).not.toHaveBeenCalled();
    });

    it('uses event slots for a class service even when the caller says APPOINTMENT', async () => {
        mockGetListedServiceById.mockResolvedValueOnce({ _id: SERVICE_ID, type: 'CLASS' });

        await listSlotsFor('APPOINTMENT');

        expect(vi.mocked(listEventTimeSlots).mock.calls[0]![1].serviceIds).toEqual([SERVICE_ID]);
        expect(mockListAvailabilityTimeSlots).not.toHaveBeenCalled();
    });

    it('uses the service type when the caller sends no serviceType', async () => {
        mockGetListedServiceById.mockResolvedValueOnce({ _id: SERVICE_ID });

        await listSlotsFor(undefined);

        expect(mockListAvailabilityTimeSlots).toHaveBeenCalledTimes(1);
        expect(listEventTimeSlots).not.toHaveBeenCalled();
    });

    it('makes exactly one Query Services call per listSlots call', async () => {
        await useActualLookup();
        vi.mocked(wixFetch).mockResolvedValueOnce({
            services: [{ _id: SERVICE_ID, type: 'CLASS' }],
        });

        await listSlotsFor(undefined);

        expect(vi.mocked(wixFetch)).toHaveBeenCalledTimes(1);
        expect(vi.mocked(wixFetch).mock.calls[0]![1]).toBe('/bookings/v2/services/query');
        expect(listEventTimeSlots).toHaveBeenCalledTimes(1);
    });
});

async function useActualLookup() {
    const actual = await vi.importActual<typeof import('../lib/wix-apis/query-services.js')>(
        '../lib/wix-apis/query-services.js',
    );
    mockGetListedServiceById.mockImplementation(actual.getListedServiceById);
}

/**
 * Bug: listSlots answered for any service id, so an anonymous caller learned that a hidden or
 * another booking app's service exists and read its free slots. Found in: DL #60 Problem 4.
 * Expected: ActionError SERVICE_NOT_FOUND (same code and message for missing, hidden, other app)
 * with no availability call; non-GUID / null input → INVALID_INPUT.
 * Actual: the availability APIs are called with the raw id.
 */
describe('listSlots service visibility and id checks (DL #60)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(wixFetch).mockReset();
    });

    async function refusalFor(wixServices: unknown[], serviceType: 'APPOINTMENT' | 'CLASS') {
        await useActualLookup();
        vi.mocked(wixFetch).mockResolvedValueOnce({ services: wixServices });
        return (await provideWixBookingsService(mockClient, config)
            .listSlots({ serviceId: SERVICE_ID, serviceType })
            .catch((caught: unknown) => caught)) as ActionError;
    }

    it("refuses a missing, a hidden and another app's service identically, calling no availability API", async () => {
        const missing = await refusalFor([], 'APPOINTMENT');
        const hidden = await refusalFor([{ _id: SERVICE_ID, hidden: true }], 'CLASS');
        const otherApp = await refusalFor([], 'CLASS');

        expect(missing).toBeInstanceOf(ActionError);
        expect(missing).toMatchObject({
            code: 'SERVICE_NOT_FOUND',
            message: 'Booking service not found.',
        });
        for (const error of [hidden, otherApp]) {
            expect(error).toBeInstanceOf(ActionError);
            expect({ code: error.code, message: error.message }).toEqual({
                code: missing.code,
                message: missing.message,
            });
        }
        expect(mockListAvailabilityTimeSlots).not.toHaveBeenCalled();
        expect(listEventTimeSlots).not.toHaveBeenCalled();
    });

    it('returns slots for a listed service, looked up by id and app id', async () => {
        await useActualLookup();
        vi.mocked(wixFetch).mockResolvedValueOnce({ services: [{ _id: SERVICE_ID }] });
        mockListAvailabilityTimeSlots.mockResolvedValueOnce([]);

        await expect(
            provideWixBookingsService(mockClient, config).listSlots({
                serviceId: SERVICE_ID,
                serviceType: 'APPOINTMENT',
            }),
        ).resolves.toEqual([]);
        expect(vi.mocked(wixFetch).mock.calls[0]![2]).toMatchObject({
            body: { query: { filter: { _id: SERVICE_ID, appId: config.bookingAppId } } },
        });
        expect(mockListAvailabilityTimeSlots).toHaveBeenCalledTimes(1);
    });

    it('queries availability with the canonical id (lowercase, trimmed)', async () => {
        mockGetListedServiceById
            .mockResolvedValueOnce({ _id: SERVICE_ID })
            .mockResolvedValueOnce({ _id: SERVICE_ID, type: 'CLASS' });
        mockListAvailabilityTimeSlots.mockResolvedValueOnce([]);
        vi.mocked(listEventTimeSlots).mockResolvedValueOnce([]);
        const service = provideWixBookingsService(mockClient, config);
        const upperCaseId = ` ${SERVICE_ID.toUpperCase()} `;

        await service.listSlots({ serviceId: upperCaseId, serviceType: 'APPOINTMENT' });
        await service.listSlots({ serviceId: upperCaseId, serviceType: 'CLASS' });

        expect(mockListAvailabilityTimeSlots.mock.calls[0]![1].serviceId).toBe(SERVICE_ID);
        expect(vi.mocked(listEventTimeSlots).mock.calls[0]![1].serviceIds).toEqual([SERVICE_ID]);
    });

    it('throws INVALID_INPUT for a non-GUID id from an in-process caller, with no Wix call', async () => {
        await useActualLookup();
        const call = provideWixBookingsService(mockClient, config).listSlots({
            serviceId: 'abc',
            serviceType: 'APPOINTMENT',
        });
        await expect(call).rejects.toMatchObject({ code: 'INVALID_INPUT' });
        expect(wixFetch).not.toHaveBeenCalled();
        expect(mockListAvailabilityTimeSlots).not.toHaveBeenCalled();
    });

    it.each([[null], [undefined], [{ serviceId: 'abc', serviceType: 'APPOINTMENT' }]])(
        'the action refuses input %j with INVALID_INPUT',
        async (input) => {
            const bookings = { listSlots: vi.fn() };
            const call = listSlots.handler(input as never, bookings as never);
            await expect(call).rejects.toBeInstanceOf(ActionError);
            await expect(call).rejects.toMatchObject({ code: 'INVALID_INPUT' });
            expect(bookings.listSlots).not.toHaveBeenCalled();
        },
    );

    it('the action passes the canonical id to the bookings service', async () => {
        const bookings = { listSlots: vi.fn(async () => []) };
        await listSlots.handler(
            { serviceId: SERVICE_ID.toUpperCase(), serviceType: 'CLASS' },
            bookings as never,
        );
        expect(bookings.listSlots).toHaveBeenCalledWith({
            serviceId: SERVICE_ID,
            serviceType: 'CLASS',
        });
    });
});
