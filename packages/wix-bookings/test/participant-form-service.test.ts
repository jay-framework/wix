// @vitest-environment node

import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ActionError } from '@jay-framework/fullstack-component';
import type { FormFieldSummaryView } from '@jay-framework/wix-forms';

vi.mock('@jay-framework/wix-server-client/client', () => ({
    wixFetch: vi.fn(),
}));

import { wixFetch } from '@jay-framework/wix-server-client/client';
import { createParticipantFormService } from '../lib/services/participant-form-service.js';
import type { WixBookingsConfig } from '../lib/config-loader.js';

/** Shaped like the real Wix `POST /bookings/v2/services/query` response (DL#58 OQ-1). */
const serviceQueryResponse = JSON.parse(
    readFileSync(
        new URL('./fixtures/participant-form/service-query-response.json', import.meta.url),
        'utf8',
    ),
);
const listedService = serviceQueryResponse.services[0];
const SERVICE_ID = listedService.id as string;
const FORM_ID = listedService.form.id as string;
const OTHER_SERVICE_ID = '11111111-2222-4333-8444-555555555555';
const THIRD_SERVICE_ID = '66666666-7777-4888-8999-000000000000';
const DEFAULT_FORM_ID = '00000000-0000-0000-0000-000000000000';

const config = { bookingAppId: listedService.appId } as WixBookingsConfig;
const wixClient = {} as Parameters<typeof createParticipantFormService>[0]['wixClient'];
const summaryFields: FormFieldSummaryView[] = [
    { target: 'first_name', label: 'First name', type: 'STRING', required: false },
] as FormFieldSummaryView[];

const mockWixFetch = vi.mocked(wixFetch);

function respondWithService(overrides: Record<string, unknown> = {}) {
    mockWixFetch.mockResolvedValue({ services: [{ ...listedService, ...overrides }] });
}

function fakeFormsService() {
    return { getFormSummaryFields: vi.fn(async (_formId: string) => summaryFields) };
}

function fakeClock(start = 1_000) {
    let current = start;
    return {
        now: () => current,
        advance: (ms: number) => {
            current += ms;
        },
    };
}

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

describe('createParticipantFormService', () => {
    beforeEach(() => {
        mockWixFetch.mockReset();
    });

    describe('resolution', () => {
        it('should resolve the summary fields of a listed service with a custom form', async () => {
            respondWithService();
            const formsService = fakeFormsService();
            const service = createParticipantFormService({ wixClient, config, formsService });

            await expect(service.getParticipantFields(SERVICE_ID)).resolves.toEqual(summaryFields);
            expect(formsService.getFormSummaryFields).toHaveBeenCalledWith(FORM_ID);
        });

        it('should resolve undefined for a hidden service without loading its form', async () => {
            respondWithService({ hidden: true });
            const formsService = fakeFormsService();
            const service = createParticipantFormService({ wixClient, config, formsService });

            await expect(service.getParticipantFields(SERVICE_ID)).resolves.toBeUndefined();
            expect(formsService.getFormSummaryFields).not.toHaveBeenCalled();
        });

        it('should resolve undefined for a service of another booking app', async () => {
            respondWithService({ appId: 'another-app-id' });
            const formsService = fakeFormsService();
            const service = createParticipantFormService({ wixClient, config, formsService });

            await expect(service.getParticipantFields(SERVICE_ID)).resolves.toBeUndefined();
            expect(formsService.getFormSummaryFields).not.toHaveBeenCalled();
        });

        it('should resolve undefined for a service Wix does not return', async () => {
            mockWixFetch.mockResolvedValue({ services: [] });
            const formsService = fakeFormsService();
            const service = createParticipantFormService({ wixClient, config, formsService });

            await expect(service.getParticipantFields(SERVICE_ID)).resolves.toBeUndefined();
        });

        it('should resolve [] for a service on the default form without loading a form', async () => {
            respondWithService({ form: { id: DEFAULT_FORM_ID } });
            const formsService = fakeFormsService();
            const service = createParticipantFormService({ wixClient, config, formsService });

            await expect(service.getParticipantFields(SERVICE_ID)).resolves.toEqual([]);
            expect(formsService.getFormSummaryFields).not.toHaveBeenCalled();
        });

        it.each([
            ['a Wix failure', new Error(`Wix 500 for form ${FORM_ID}`)],
            ['an empty summary', new Error('Could not load participant form fields from Wix.')],
        ])('should reject with a plain Error on %s', async (_case, failure) => {
            respondWithService();
            const formsService = fakeFormsService();
            formsService.getFormSummaryFields.mockRejectedValue(failure);
            const service = createParticipantFormService({ wixClient, config, formsService });

            const call = service.getParticipantFields(SERVICE_ID);
            await expect(call).rejects.toBe(failure);
            await expect(call).rejects.not.toBeInstanceOf(ActionError);
        });
    });

    describe('memo', () => {
        it('should reject a maxEntries below 1', () => {
            expect(() =>
                createParticipantFormService({
                    wixClient,
                    config,
                    formsService: fakeFormsService(),
                    maxEntries: 0,
                }),
            ).toThrow(/maxEntries/);
        });

        it('should not call Wix again for a second call within the TTL', async () => {
            respondWithService();
            const clock = fakeClock();
            const service = createParticipantFormService({
                wixClient,
                config,
                formsService: fakeFormsService(),
                now: clock.now,
            });

            await service.getParticipantFields(SERVICE_ID);
            clock.advance(299_999);
            await expect(service.getParticipantFields(SERVICE_ID)).resolves.toEqual(summaryFields);
            expect(mockWixFetch).toHaveBeenCalledTimes(1);
        });

        it('should share one Wix round trip between concurrent calls', async () => {
            respondWithService();
            const service = createParticipantFormService({
                wixClient,
                config,
                formsService: fakeFormsService(),
            });

            await Promise.all([
                service.getParticipantFields(SERVICE_ID),
                service.getParticipantFields(SERVICE_ID),
            ]);
            expect(mockWixFetch).toHaveBeenCalledTimes(1);
        });

        it('should refetch once the TTL has passed', async () => {
            respondWithService();
            const clock = fakeClock();
            const service = createParticipantFormService({
                wixClient,
                config,
                formsService: fakeFormsService(),
                now: clock.now,
            });

            await service.getParticipantFields(SERVICE_ID);
            clock.advance(300_000);
            await service.getParticipantFields(SERVICE_ID);
            expect(mockWixFetch).toHaveBeenCalledTimes(2);
        });

        it('should drop an expired entry on read even when the refetch fails', async () => {
            respondWithService();
            const clock = fakeClock();
            const formsService = fakeFormsService();
            const service = createParticipantFormService({
                wixClient,
                config,
                formsService,
                now: clock.now,
            });

            await service.getParticipantFields(SERVICE_ID);
            clock.advance(300_000);
            formsService.getFormSummaryFields.mockRejectedValueOnce(new Error('Wix down'));
            await expect(service.getParticipantFields(SERVICE_ID)).rejects.toThrow('Wix down');
            await service.getParticipantFields(SERVICE_ID);
            expect(mockWixFetch).toHaveBeenCalledTimes(3);
        });

        it('should not keep a rejected lookup', async () => {
            respondWithService();
            const formsService = fakeFormsService();
            formsService.getFormSummaryFields.mockRejectedValueOnce(new Error('Wix down'));
            const service = createParticipantFormService({ wixClient, config, formsService });

            await expect(service.getParticipantFields(SERVICE_ID)).rejects.toThrow('Wix down');
            await expect(service.getParticipantFields(SERVICE_ID)).resolves.toEqual(summaryFields);
            expect(mockWixFetch).toHaveBeenCalledTimes(2);
        });

        it('should not keep a lookup of a service that is not listed', async () => {
            respondWithService({ hidden: true });
            const service = createParticipantFormService({
                wixClient,
                config,
                formsService: fakeFormsService(),
            });

            await service.getParticipantFields(SERVICE_ID);
            await service.getParticipantFields(SERVICE_ID);
            expect(mockWixFetch).toHaveBeenCalledTimes(2);
        });

        it.each([
            [
                'rejects',
                (lookup: ReturnType<typeof deferred<unknown>>) => lookup.reject(new Error('late')),
            ],
            [
                'resolves undefined',
                (lookup: ReturnType<typeof deferred<unknown>>) => lookup.resolve({ services: [] }),
            ],
        ])(
            'should keep the newer entry when a replaced stale lookup %s',
            async (_case, settleStaleLookup) => {
                const staleLookup = deferred<unknown>();
                mockWixFetch.mockReturnValueOnce(staleLookup.promise as never);
                mockWixFetch.mockResolvedValue({ services: [listedService] });
                const clock = fakeClock();
                const service = createParticipantFormService({
                    wixClient,
                    config,
                    formsService: fakeFormsService(),
                    now: clock.now,
                });

                const staleCall = service.getParticipantFields(SERVICE_ID);
                clock.advance(300_000);
                await service.getParticipantFields(SERVICE_ID);
                settleStaleLookup(staleLookup);
                await staleCall.catch(() => undefined);

                await service.getParticipantFields(SERVICE_ID);
                expect(mockWixFetch).toHaveBeenCalledTimes(2);
            },
        );

        it('should evict the first inserted entry when full', async () => {
            mockWixFetch.mockImplementation(async (_client, _path, options) => {
                const serviceId = (options as { body: { query: { filter: { _id: string } } } }).body
                    .query.filter._id;
                return { services: [{ ...listedService, id: serviceId }] } as never;
            });
            const service = createParticipantFormService({
                wixClient,
                config,
                formsService: fakeFormsService(),
                maxEntries: 2,
            });

            await service.getParticipantFields(SERVICE_ID);
            await service.getParticipantFields(OTHER_SERVICE_ID);
            await service.getParticipantFields(THIRD_SERVICE_ID);
            mockWixFetch.mockClear();

            await service.getParticipantFields(OTHER_SERVICE_ID);
            expect(mockWixFetch).not.toHaveBeenCalled();
            await service.getParticipantFields(SERVICE_ID);
            expect(mockWixFetch).toHaveBeenCalledTimes(1);
        });

        it('should not share entries between two service instances', async () => {
            respondWithService();
            const first = createParticipantFormService({
                wixClient,
                config,
                formsService: fakeFormsService(),
            });
            const second = createParticipantFormService({
                wixClient,
                config,
                formsService: fakeFormsService(),
            });

            await first.getParticipantFields(SERVICE_ID);
            await second.getParticipantFields(SERVICE_ID);
            expect(mockWixFetch).toHaveBeenCalledTimes(2);
        });

        it('may return [] from the memo for a default-form service', async () => {
            respondWithService({ form: { id: DEFAULT_FORM_ID } });
            const service = createParticipantFormService({
                wixClient,
                config,
                formsService: fakeFormsService(),
            });

            await service.getParticipantFields(SERVICE_ID);
            await expect(service.getParticipantFields(SERVICE_ID)).resolves.toEqual([]);
            expect(mockWixFetch).toHaveBeenCalledTimes(1);
        });
    });
});
