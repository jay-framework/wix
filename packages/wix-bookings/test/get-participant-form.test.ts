// @vitest-environment node

import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { ActionError } from '@jay-framework/fullstack-component';
import { getParticipantForm } from '../lib/actions/bookings-actions.js';
import {
    WIX_BOOKINGS_PARTICIPANT_FORM_SERVICE,
    type ParticipantFormService,
} from '../lib/services/participant-form-service-marker.js';

const SERVICE_ID = '78ff9d4d-0f5a-4c1e-9d2b-6a1f3c2e8b10';
const FORM_ID = 'bbb199c4-9f44-46e8-baaa-05e101851965';
const summaryFields = [{ target: 'first_name', label: 'First name', type: 'STRING' }];

function fakeParticipantForms(
    result: () => ReturnType<ParticipantFormService['getParticipantFields']>,
) {
    return { getParticipantFields: vi.fn(result) };
}

function silenceErrorLog() {
    return vi.spyOn(console, 'error').mockImplementation(() => undefined);
}

describe('getParticipantForm query', () => {
    it('should be a GET query that injects only the participant-form service', async () => {
        expect(getParticipantForm.services).toEqual([WIX_BOOKINGS_PARTICIPANT_FORM_SERVICE]);
        expect(getParticipantForm.method).toBe('GET');

        const participantForms = fakeParticipantForms(async () => summaryFields as never);
        const result = await getParticipantForm.handler(
            { serviceId: `  ${SERVICE_ID}  ` },
            participantForms,
        );
        expect(participantForms.getParticipantFields).toHaveBeenCalledWith(SERVICE_ID);
        expect(result).toEqual({ fields: summaryFields });
    });

    it.each([['../x'], ['not-a-guid'], [''], [undefined]])(
        'should refuse serviceId %s with INVALID_INPUT and no lookup',
        async (serviceId) => {
            const participantForms = fakeParticipantForms(async () => []);
            const call = getParticipantForm.handler({ serviceId }, participantForms);
            await expect(call).rejects.toBeInstanceOf(ActionError);
            await expect(call).rejects.toMatchObject({ code: 'INVALID_INPUT' });
            expect(participantForms.getParticipantFields).not.toHaveBeenCalled();
        },
    );

    it('should answer SERVICE_NOT_FOUND with a fixed message when the service is not listed', async () => {
        const participantForms = fakeParticipantForms(async () => undefined);
        const call = getParticipantForm.handler({ serviceId: SERVICE_ID }, participantForms);
        await expect(call).rejects.toBeInstanceOf(ActionError);
        await expect(call).rejects.toMatchObject({
            code: 'SERVICE_NOT_FOUND',
            message: 'This booking service is not available.',
        });
    });

    it('should return no fields for a default-form service', async () => {
        const participantForms = fakeParticipantForms(async () => []);
        await expect(
            getParticipantForm.handler({ serviceId: SERVICE_ID }, participantForms),
        ).resolves.toEqual({ fields: [] });
    });

    it('should answer FORM_UNAVAILABLE with a fixed message that never names the form', async () => {
        const errorLog = silenceErrorLog();
        const participantForms = fakeParticipantForms(async () => {
            throw new Error(`Wix failed to load form ${FORM_ID}`);
        });

        const call = getParticipantForm.handler({ serviceId: SERVICE_ID }, participantForms);
        await expect(call).rejects.toBeInstanceOf(ActionError);
        await expect(call).rejects.toMatchObject({
            code: 'FORM_UNAVAILABLE',
            message: 'Participant form is not available.',
        });
        await expect(call).rejects.not.toHaveProperty('message', expect.stringContaining(FORM_ID));
        expect(errorLog).toHaveBeenCalled();
        errorLog.mockRestore();
    });

    it('should keep the client import graph free of the server-only resolver and wix-forms', () => {
        const markerSource = readFileSync(
            new URL('../lib/services/participant-form-service-marker.ts', import.meta.url),
            'utf8',
        );
        const runtimeImports = markerSource
            .split('\n')
            .filter((line) => /^import\s/.test(line) && !/^import\s+type\s/.test(line));
        expect(runtimeImports.join('\n')).not.toMatch(/participant-form-service['.]|wix-forms/);
    });
});
