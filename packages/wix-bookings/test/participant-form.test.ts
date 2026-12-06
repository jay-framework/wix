// @vitest-environment node

/**
 * DL #51 tests 5, 8 and 18: bookings reads its participant form through Get Form, with real
 * `required` flags, and lists what it cannot show instead of dropping it. Expected values come
 * from the log's fixture table (bookings column), never from current output.
 */

import { QA_SERVICE_ID, SERVICE_ID, DEFAULT_FORM_SERVICE_ID } from './support/service-ids.js';
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';

vi.mock('@jay-framework/stack-server-runtime', () => ({
    registerService: vi.fn(),
}));
vi.mock('@jay-framework/wix-server-client/client', () => ({ wixFetch: vi.fn() }));
vi.mock('../lib/wix-apis/query-services.js', async (importActual) => ({
    ...(await importActual<typeof import('../lib/wix-apis/query-services.js')>()),
    queryBookingServices: vi.fn(),
    getBookingServiceById: vi.fn(),
    getListedServiceById: vi.fn(),
}));

import { readFileSync } from 'node:fs';
import { ActionError } from '@jay-framework/fullstack-component';
import { readFieldKey, type RawForm } from '@jay-framework/wix-forms';
import { wixFetch } from '@jay-framework/wix-server-client/client';
import { getListedServiceById } from '../lib/wix-apis/query-services.js';
import { createWixBookingsService } from '../lib/services/create-wix-bookings-service.js';
import { getParticipantForm } from '../lib/actions/bookings-actions.js';
import {
    projectParticipantForm,
    toBookingFieldType,
    toFormFieldView,
} from '../lib/utils/participant-form.js';
import type { BookingFormFieldView } from '../lib/types.js';
import {
    QA_FORM_ID,
    ZERO_FORM_ID,
    formsReturning,
    rawFormFixture,
    type GetFormFixture,
} from './support/form-kinds.js';

const mockGetListedServiceById = vi.mocked(getListedServiceById);
const mockClient = {} as Parameters<typeof createWixBookingsService>[0];
const config = {
    bookingAppId: 'booking-app-1',
    staffResourceTypeId: '',
    slotWindowDays: 14,
    postCheckoutUrl: '/book',
};

function fieldOf(fixture: GetFormFixture, target: string) {
    const raw = (rawFormFixture(fixture).formFields ?? []).find(
        (field) => field.inputOptions?.target === target,
    );
    if (!raw) throw new Error(`no field ${target} in ${fixture}`);
    return raw;
}

/** The log's fixture table, bookings 1b column: undefined = unsupported. */
const BOOKING_TYPE: Array<[GetFormFixture, string, BookingFormFieldView['type'] | undefined]> = [
    ['booking-form-all-kinds', 'first_name', 'STRING'],
    ['booking-form-all-kinds', 'last_name', 'STRING'],
    ['booking-form-all-kinds', 'phone', 'PHONE'],
    ['booking-form-all-kinds', 'email', 'EMAIL'],
    // DL #52 flips row 13: a visible Multi-line address is supported.
    ['booking-form-all-kinds', 'address', 'ADDRESS'],
    ['booking-form-all-kinds', 'add_your_message', 'STRING'],
    ['booking-form-all-kinds', 'long_answer_1135', 'STRING'],
    ['booking-form-all-kinds', 'form_field_e966', 'BOOLEAN'],
    ['booking-form-all-kinds', 'dropdown_7b7d', undefined],
    ['booking-form-all-kinds', 'date_picker_99d5', undefined],
    ['booking-form-all-kinds', 'multi_choice_acf9', undefined],
    ['booking-form-all-kinds', 'file_upload_1ffc', undefined],
    ['contact-form', 'first_name_5820', 'STRING'],
    ['contact-form', 'email_7e06', 'EMAIL'],
    ['contact-form', 'interests', undefined],
    ['contact-form', 'country', undefined],
    ['contact-form', 'form_field_aa5f', 'BOOLEAN'],
];

const noView = { placeholder: '', options: [] };

/** booking-form.json and default-form.json (F4: the same 7 fields), in layout order. */
const BOOKING_FORM_PROJECTION = {
    fields: [
        {
            target: 'first_name',
            label: 'First name',
            type: 'STRING',
            required: true,
            longText: false,
            ...noView,
        },
        {
            target: 'last_name',
            label: 'Last name',
            type: 'STRING',
            required: true,
            longText: false,
            ...noView,
        },
        {
            target: 'email',
            label: 'Email',
            type: 'EMAIL',
            required: true,
            longText: false,
            ...noView,
        },
        {
            target: 'phone',
            label: 'Phone',
            type: 'PHONE',
            required: false,
            longText: false,
            ...noView,
        },
        {
            target: 'address',
            label: 'Multi-line address',
            type: 'ADDRESS',
            required: true,
            longText: false,
            ...noView,
            address: expect.any(Object),
        },
        {
            target: 'add_your_message',
            label: 'Add your message',
            type: 'STRING',
            required: false,
            longText: true,
            ...noView,
        },
    ],
    unsupportedFields: [],
};

describe('toBookingFieldType (DL #51 test 5)', () => {
    it.each(BOOKING_TYPE)('%s %s → %s', (fixture, target, type) => {
        expect(toBookingFieldType(readFieldKey(fieldOf(fixture, target)))).toBe(type);
    });
});

describe('toFormFieldView', () => {
    const base = { target: 't', label: 'T', required: true, placeholder: '', options: [] };

    it.each([
        [{ ...base, type: 'STRING', longText: true }, 'textarea'],
        [{ ...base, type: 'STRING', longText: false }, 'text'],
        [{ ...base, type: 'EMAIL', longText: false }, 'email'],
        [{ ...base, type: 'PHONE', longText: false }, 'tel'],
        [{ ...base, type: 'URL', longText: false }, 'url'],
        [{ ...base, type: 'BOOLEAN', longText: false }, 'checkbox'],
    ] as Array<[BookingFormFieldView, string]>)('maps %j to %s', (view, inputType) => {
        expect(toFormFieldView(view)).toMatchObject({
            target: 't',
            label: 'T',
            required: true,
            inputType,
        });
    });
});

describe('WixBookingsService.getParticipantForm (DL #51 §3)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.spyOn(console, 'warn').mockImplementation(() => {});
    });
    afterEach(() => vi.restoreAllMocks());

    /** DL #52 B2: the address is a field with all 247 countries; nothing is unsupported. */
    it('reads the QA form through getRawForm, in layout order, with the address supported', async () => {
        mockGetListedServiceById.mockResolvedValue({ form: { id: QA_FORM_ID } });
        const forms = formsReturning(rawFormFixture('booking-form'));

        const projected = await createWixBookingsService(mockClient, config).getParticipantForm(
            QA_SERVICE_ID,
            forms,
        );

        expect(projected).toEqual(BOOKING_FORM_PROJECTION);
        const address = projected.fields.find((field) => field.type === 'ADDRESS')!.address!;
        expect(address.countries).toHaveLength(247);
        expect(forms.getRawForm).toHaveBeenCalledWith(QA_FORM_ID);
        expect(mockGetListedServiceById).toHaveBeenCalledWith(
            mockClient,
            QA_SERVICE_ID,
            config.bookingAppId,
        );
    });

    /** F4 / Q16: the all-zero id is the site's default "Booking form", a real form. */
    it('reads the default form (all-zero id) like any other form', async () => {
        mockGetListedServiceById.mockResolvedValue({ form: { id: ZERO_FORM_ID } });
        const forms = formsReturning(rawFormFixture('default-form'));

        const projected = await createWixBookingsService(mockClient, config).getParticipantForm(
            DEFAULT_FORM_SERVICE_ID,
            forms,
        );

        expect(projected).toEqual(BOOKING_FORM_PROJECTION);
        expect(forms.getRawForm).toHaveBeenCalledWith(ZERO_FORM_ID);
    });

    it('skips a hidden field with a server warning', async () => {
        const form = rawFormFixture('booking-form');
        form.formFields!.find((field) => field.inputOptions?.target === 'phone')!.hidden = true;
        mockGetListedServiceById.mockResolvedValue({ form: { id: QA_FORM_ID } });

        const projected = await createWixBookingsService(mockClient, config).getParticipantForm(
            QA_SERVICE_ID,
            formsReturning(form),
        );

        expect(projected.fields.map((field) => field.target)).not.toContain('phone');
        expect(projected.unsupportedFields.map((field) => field.target)).not.toContain('phone');
        expect(console.warn).toHaveBeenCalledWith(
            `[wix-bookings] Form ${QA_FORM_ID}: hidden field "Phone" is ignored; bookings cannot fill hidden fields.`,
        );
    });

    it('names a required hidden field in its warning', async () => {
        const form = rawFormFixture('booking-form');
        form.formFields!.find((field) => field.inputOptions?.target === 'email')!.hidden = true;
        mockGetListedServiceById.mockResolvedValue({ form: { id: QA_FORM_ID } });

        await createWixBookingsService(mockClient, config).getParticipantForm(
            QA_SERVICE_ID,
            formsReturning(form),
        );

        expect(console.warn).toHaveBeenCalledWith(
            `[wix-bookings] Form ${QA_FORM_ID}: required hidden field "Email" is ignored; bookings cannot fill hidden fields.`,
        );
    });

    it('ignores an untargeted input with a server warning', async () => {
        const form = rawFormFixture('booking-form');
        delete form.formFields!.find((field) => field.inputOptions?.target === 'phone')!
            .inputOptions!.target;
        mockGetListedServiceById.mockResolvedValue({ form: { id: QA_FORM_ID } });

        const projected = await createWixBookingsService(mockClient, config).getParticipantForm(
            QA_SERVICE_ID,
            formsReturning(form),
        );

        expect(projected.fields.map((field) => field.target)).not.toContain('phone');
        expect(console.warn).toHaveBeenCalledWith(
            `[wix-bookings] Form ${QA_FORM_ID}: field "Phone" has no target in Wix and is ignored.`,
        );
    });

    /** DL #51 test 8a. Security: a crafted form id never reaches a Get Form path. */
    it('throws for a non-GUID form id without calling getRawForm', async () => {
        mockGetListedServiceById.mockResolvedValue({ form: { id: '../x' } });
        const forms = formsReturning(rawFormFixture('booking-form'));

        await expect(
            createWixBookingsService(mockClient, config).getParticipantForm(SERVICE_ID, forms),
        ).rejects.toThrow('Form ID is not a valid Wix form id.');
        expect(forms.getRawForm).not.toHaveBeenCalled();
    });

    it('throws when the service has no form', async () => {
        const forms = formsReturning(rawFormFixture('booking-form'));
        const service = createWixBookingsService(mockClient, config);

        mockGetListedServiceById.mockResolvedValueOnce({});
        await expect(service.getParticipantForm(SERVICE_ID, forms)).rejects.toThrow(
            'This booking service has no participant form.',
        );
        expect(forms.getRawForm).not.toHaveBeenCalled();
    });

    /** DL #51 Q15 + DL #60: an object never reaches the query filter, even from an in-process caller. */
    it('rejects a non-string service id with INVALID_INPUT before calling Wix', async () => {
        await useActualLookup();
        const forms = formsReturning(rawFormFixture('booking-form'));
        const call = createWixBookingsService(mockClient, config).getParticipantForm(
            { $ne: null } as unknown as string,
            forms,
        );
        await expect(call).rejects.toBeInstanceOf(ActionError);
        await expect(call).rejects.toMatchObject({ code: 'INVALID_INPUT' });
        expect(wixFetch).not.toHaveBeenCalled();
    });
});

async function useActualLookup() {
    const actual = await vi.importActual<typeof import('../lib/wix-apis/query-services.js')>(
        '../lib/wix-apis/query-services.js',
    );
    mockGetListedServiceById.mockImplementation(actual.getListedServiceById);
}

/**
 * Bug: a missing, hidden or other-app service id was a 500 (missing) or exposed the participant
 * form (hidden, other app). Found in: DL #60 Problem 1-2.
 * Expected: one ActionError SERVICE_NOT_FOUND (same code and message for all three), no Get Form.
 * Actual: plain Error 'Booking service not found.' for missing; the form for hidden / other app.
 */
describe('WixBookingsService.getParticipantForm visibility (DL #60)', () => {
    const forms = () => formsReturning(rawFormFixture('booking-form'));
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(wixFetch).mockReset();
    });
    afterEach(() => vi.restoreAllMocks());

    async function refusalFor(wixServices: unknown[]) {
        await useActualLookup();
        vi.mocked(wixFetch).mockResolvedValueOnce({ services: wixServices });
        const formsService = forms();
        const error = await createWixBookingsService(mockClient, config)
            .getParticipantForm(QA_SERVICE_ID, formsService)
            .catch((caught: unknown) => caught);
        expect(formsService.getRawForm).not.toHaveBeenCalled();
        return error as ActionError;
    }

    it("refuses a missing, a hidden and another app's service identically", async () => {
        const missing = await refusalFor([]);
        const hidden = await refusalFor([
            { _id: QA_SERVICE_ID, hidden: true, form: { id: QA_FORM_ID } },
        ]);
        // Wix filters another app's service out by the appId in the query: an empty result.
        const otherApp = await refusalFor([]);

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
        expect(vi.mocked(wixFetch).mock.calls[2]![2]).toMatchObject({
            body: { query: { filter: { _id: QA_SERVICE_ID, appId: config.bookingAppId } } },
        });
    });

    it.each([['abc'], [{}], [' '], [`${QA_SERVICE_ID}\nx`], [`${QA_SERVICE_ID}0`]])(
        'refuses service id %j with INVALID_INPUT and no Wix call',
        async (serviceId) => {
            await useActualLookup();
            const call = createWixBookingsService(mockClient, config).getParticipantForm(
                serviceId as unknown as string,
                forms(),
            );
            await expect(call).rejects.toMatchObject({ code: 'INVALID_INPUT' });
            expect(wixFetch).not.toHaveBeenCalled();
        },
    );

    it('lowercases an upper-case GUID into the query filter', async () => {
        await useActualLookup();
        vi.mocked(wixFetch).mockResolvedValueOnce({
            services: [{ _id: QA_SERVICE_ID, form: { id: QA_FORM_ID } }],
        });

        await createWixBookingsService(mockClient, config).getParticipantForm(
            ` ${QA_SERVICE_ID.toUpperCase()} `,
            forms(),
        );

        expect(vi.mocked(wixFetch).mock.calls[0]![2]).toMatchObject({
            body: { query: { filter: { _id: QA_SERVICE_ID, appId: config.bookingAppId } } },
        });
    });
});

describe('wixBookings.getParticipantForm query (DL #51 test 8b)', () => {
    /**
     * Bug: a non-string serviceId was refused as a 500 INTERNAL_ERROR (found live, L1 run).
     * Expected: a caller mistake is a 4xx ActionError INVALID_INPUT (as DL #49 does for form ids),
     * and the bookings service is never called.
     */
    it.each([[{ $ne: null }], [''], [undefined], ['abc'], [' '], [`${SERVICE_ID}\nx`]])(
        'refuses serviceId %j with an INVALID_INPUT ActionError',
        async (serviceId) => {
            const bookings = { getParticipantForm: vi.fn() };
            const call = getParticipantForm.handler(
                { serviceId } as unknown as { serviceId: string },
                bookings as never,
                formsReturning(rawFormFixture('booking-form')),
            );
            await expect(call).rejects.toBeInstanceOf(ActionError);
            await expect(call).rejects.toMatchObject({ code: 'INVALID_INPUT' });
            expect(bookings.getParticipantForm).not.toHaveBeenCalled();
        },
    );

    it('refuses a null input with INVALID_INPUT, not a TypeError', async () => {
        const bookings = { getParticipantForm: vi.fn() };
        const call = getParticipantForm.handler(
            null as unknown as { serviceId: string },
            bookings as never,
            formsReturning(rawFormFixture('booking-form')),
        );
        await expect(call).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    });

    it('passes the canonical (lowercase, trimmed) id to the bookings service', async () => {
        const bookings = { getParticipantForm: vi.fn(async () => BOOKING_FORM_PROJECTION) };
        const forms = formsReturning(rawFormFixture('booking-form'));
        await getParticipantForm.handler(
            { serviceId: ` ${SERVICE_ID.toUpperCase()}\t` },
            bookings as never,
            forms,
        );
        expect(bookings.getParticipantForm).toHaveBeenCalledWith(SERVICE_ID, forms);
    });

    it('accepts only a serviceId', () => {
        expectTypeOf<Parameters<typeof getParticipantForm.handler>[0]>().toEqualTypeOf<{
            serviceId: string;
        }>();
    });

    it('passes the service id and the forms service to the bookings service', async () => {
        const bookings = { getParticipantForm: vi.fn(async () => BOOKING_FORM_PROJECTION) };
        const forms = formsReturning(rawFormFixture('booking-form'));

        const result = await getParticipantForm.handler(
            { serviceId: SERVICE_ID },
            bookings as never,
            forms,
        );

        expect(result).toBe(BOOKING_FORM_PROJECTION);
        expect(bookings.getParticipantForm).toHaveBeenCalledWith(SERVICE_ID, forms);
    });
});

/**
 * Bug: a participant phone field made through the Form Schemas API (`STRING` + `TEXT_INPUT` +
 *   `PHONE`) is listed as unsupported, so a required one blocks booking.
 * Found in: DL #59 branch merge review (testbed /dl55, /dl56 validate failures); fixed by the
 *   wix-forms DL #51 addendum (2026-11-17), whose classifier bookings shares.
 * Expected: a `PHONE` participant field with config `defaultPhoneCountry` rules, like `PHONE_INPUT`.
 * Actual: `toBookingFieldType` returns undefined and the field is in `unsupportedFields`.
 */
describe('participant TEXT_INPUT + PHONE field (DL #51 addendum 2026-11-17)', () => {
    function textInputPhoneForm(): RawForm {
        const url = new URL(
            '../../wix-forms/test/fixtures/format-parity/text-input-phone-field-schema.json',
            import.meta.url,
        );
        return (JSON.parse(readFileSync(url, 'utf8')) as { form: RawForm }).form;
    }

    it('should project the field as PHONE with phone rules', () => {
        const projected = projectParticipantForm(textInputPhoneForm(), 'form-1', () => {}, {
            defaultPhoneCountry: 'IL',
        });
        expect(projected.unsupportedFields).toEqual([]);
        expect(projected.fields.find((field) => field.target === 'phone')).toMatchObject({
            type: 'PHONE',
            phone: { defaultCountry: 'IL' },
        });
    });
});
