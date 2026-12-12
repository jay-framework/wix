// @vitest-environment node

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@jay-framework/wix-server-client/client', () => ({
    wixFetch: vi.fn(),
}));

import { wixFetch } from '@jay-framework/wix-server-client/client';
import { ActionError } from '@jay-framework/fullstack-component';
import {
    getListedServiceById,
    isListedService,
    queryBookingServices,
} from '../lib/wix-apis/query-services.js';
import { createWixBookingsService } from '../lib/services/create-wix-bookings-service.js';
import { QA_SERVICE_ID, SERVICE_ID } from './support/service-ids.js';

const mockWixFetch = vi.mocked(wixFetch);
const mockClient = {} as Parameters<typeof queryBookingServices>[0];

describe('queryBookingServices', () => {
    beforeEach(() => {
        mockWixFetch.mockReset();
    });

    it('should fetch all pages when Wix returns a full page of services', async () => {
        const firstPage = Array.from({ length: 100 }, (_, index) => ({
            _id: `svc-${index}`,
            name: `Service ${index}`,
        }));
        mockWixFetch.mockResolvedValueOnce({ services: firstPage }).mockResolvedValueOnce({
            services: [{ _id: 'svc-100', name: 'Service 100' }],
        });

        const services = await queryBookingServices(mockClient, 'app-1');

        expect(mockWixFetch).toHaveBeenCalledTimes(2);
        expect(services).toHaveLength(101);
        expect(mockWixFetch.mock.calls[1]?.[2]).toMatchObject({
            body: {
                query: {
                    paging: { limit: 100, offset: 100 },
                },
            },
        });
    });

    it('should stop after the first page when fewer than 100 services are returned', async () => {
        mockWixFetch.mockResolvedValueOnce({
            services: [{ _id: 'svc-1', name: 'Consultation' }],
        });

        const services = await queryBookingServices(mockClient, 'app-1');

        expect(mockWixFetch).toHaveBeenCalledTimes(1);
        expect(services).toHaveLength(1);
    });
});

/**
 * Bug: the participant-form lookup filtered by _id only, so a hidden or another booking app's
 * service resolved. Found in: DL #60 Problem 1.
 * Expected: a service resolves only when listServices would list it (appId in the filter, !hidden).
 * Actual: getBookingServiceById returns any service with that id.
 */
describe('getListedServiceById (DL #60)', () => {
    const APP_ID = 'booking-app-1';
    beforeEach(() => {
        mockWixFetch.mockReset();
    });

    it('queries by id and the booking app id, and returns a listed service', async () => {
        const listed = { _id: QA_SERVICE_ID, name: 'QA Consultation' };
        mockWixFetch.mockResolvedValueOnce({ services: [listed] });

        await expect(getListedServiceById(mockClient, QA_SERVICE_ID, APP_ID)).resolves.toEqual(
            listed,
        );
        expect(mockWixFetch).toHaveBeenCalledWith(mockClient, '/bookings/v2/services/query', {
            method: 'POST',
            body: {
                query: { filter: { _id: QA_SERVICE_ID, appId: APP_ID }, paging: { limit: 1 } },
            },
        });
    });

    it('returns undefined for a hidden service', async () => {
        mockWixFetch.mockResolvedValueOnce({ services: [{ _id: QA_SERVICE_ID, hidden: true }] });
        await expect(
            getListedServiceById(mockClient, QA_SERVICE_ID, APP_ID),
        ).resolves.toBeUndefined();
    });

    it("leaves another app's service to Wix's appId filter: an empty result is undefined", async () => {
        mockWixFetch.mockResolvedValueOnce({ services: [] });
        await expect(
            getListedServiceById(mockClient, QA_SERVICE_ID, APP_ID),
        ).resolves.toBeUndefined();
        expect(mockWixFetch.mock.calls[0]?.[2]).toMatchObject({
            body: { query: { filter: { appId: APP_ID } } },
        });
    });

    it('throws INVALID_INPUT for a non-GUID id before any Wix call', async () => {
        const call = getListedServiceById(mockClient, { $ne: null }, APP_ID);
        await expect(call).rejects.toBeInstanceOf(ActionError);
        await expect(call).rejects.toMatchObject({ code: 'INVALID_INPUT' });
        expect(mockWixFetch).not.toHaveBeenCalled();
    });

    it('isListedService is false only for a hidden service', () => {
        expect(isListedService({ _id: SERVICE_ID })).toBe(true);
        expect(isListedService({ _id: SERVICE_ID, hidden: false })).toBe(true);
        expect(isListedService({ _id: SERVICE_ID, hidden: true })).toBe(false);
    });

    it('agrees with listServices on which services are listed', async () => {
        const fixtures = [
            { _id: SERVICE_ID, name: 'Plain' },
            { _id: QA_SERVICE_ID, name: 'Shown', hidden: false },
            { _id: '5e7c0a00-0000-4000-8000-0000000000b2', name: 'Hidden', hidden: true },
        ];
        mockWixFetch.mockResolvedValueOnce({ services: fixtures });
        const listedByListServices = (
            await createWixBookingsService(mockClient, {
                bookingAppId: APP_ID,
                staffResourceTypeId: '',
                slotWindowDays: 14,
                postCheckoutUrl: '/book',
            }).listServices()
        ).map((service) => service.id);

        const listedByLookup: string[] = [];
        for (const fixture of fixtures) {
            mockWixFetch.mockResolvedValueOnce({ services: [fixture] });
            const found = await getListedServiceById(mockClient, fixture._id, APP_ID);
            if (found) listedByLookup.push(fixture._id);
        }

        expect(listedByLookup).toEqual([SERVICE_ID, QA_SERVICE_ID]);
        expect(listedByListServices).toEqual(listedByLookup);
    });
});
