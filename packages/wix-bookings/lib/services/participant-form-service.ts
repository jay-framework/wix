import type { WixClient } from '@wix/sdk';
import type { FormFieldSummaryView, WixFormsService } from '@jay-framework/wix-forms';
import type { WixBookingsConfig } from '../config-loader.js';
import { getBookingServiceById, isListedService } from '../wix-apis/query-services.js';
import { participantFormId } from '../utils/format.js';
import type { ParticipantFormService } from './participant-form-service-marker.js';

const DEFAULT_MAX_ENTRIES = 200;
const DEFAULT_TTL_MS = 300_000;

type ParticipantFields = FormFieldSummaryView[] | undefined;

interface MemoEntry {
    promise: Promise<ParticipantFields>;
    storedAt: number;
}

export interface ParticipantFormServiceDeps {
    wixClient: WixClient;
    config: WixBookingsConfig;
    formsService: Pick<WixFormsService, 'getFormSummaryFields'>;
    now?: () => number;
    maxEntries?: number;
    ttlMs?: number;
}

/**
 * Server-only: resolves a visible service's participant form fields from Wix's own service record,
 * memoized per instance (promise memo, TTL + FIFO bound; failures and non-visible services never kept).
 */
export function createParticipantFormService(
    deps: ParticipantFormServiceDeps,
): ParticipantFormService {
    const { now = Date.now, maxEntries = DEFAULT_MAX_ENTRIES, ttlMs = DEFAULT_TTL_MS } = deps;
    if (maxEntries < 1) {
        throw new Error(
            `createParticipantFormService: maxEntries must be at least 1 (got ${maxEntries}); pass a positive bound or omit it for the default.`,
        );
    }
    const entries = new Map<string, MemoEntry>();

    function freshEntry(serviceId: string): MemoEntry | undefined {
        const entry = entries.get(serviceId);
        if (entry && now() - entry.storedAt >= ttlMs) {
            entries.delete(serviceId);
            return undefined;
        }
        return entry;
    }

    function store(serviceId: string, promise: Promise<ParticipantFields>) {
        if (entries.size >= maxEntries) {
            const oldestServiceId = entries.keys().next().value as string;
            entries.delete(oldestServiceId);
        }
        entries.set(serviceId, { promise, storedAt: now() });
        const forgetIfStillCurrent = () => {
            if (entries.get(serviceId)?.promise === promise) entries.delete(serviceId);
        };
        promise.then((fields) => {
            if (fields === undefined) forgetIfStillCurrent();
        }, forgetIfStillCurrent);
    }

    async function resolveFields(serviceId: string): Promise<ParticipantFields> {
        const raw = await getBookingServiceById(deps.wixClient, serviceId);
        if (!raw || !isListedService(raw, deps.config.bookingAppId)) return undefined;
        const formId = participantFormId(raw.form);
        return formId ? deps.formsService.getFormSummaryFields(formId) : [];
    }

    return {
        getParticipantFields(serviceId) {
            const cached = freshEntry(serviceId);
            if (cached) return cached.promise;
            const promise = resolveFields(serviceId);
            store(serviceId, promise);
            return promise;
        },
    };
}
