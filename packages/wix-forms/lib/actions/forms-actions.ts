import { makeJayAction } from '@jay-framework/fullstack-component';
import { hasService, getService } from '@jay-framework/stack-server-runtime';
import { resolveRequestIdentity } from '@jay-framework/wix-server-client';
import { WIX_FORMS_SERVICE } from '../services/wix-forms-service-marker.js';
import { WIX_FORMS_SUBMIT_HOOKS } from '../services/wix-forms-submit-hooks.js';
import { identitySubmitDeps, runSubmission, selectHook } from '../submission/run-submission.js';
import type { SubmitFormResult, SubmitRequestInput } from '../types.js';
import { canonicalFormId } from '../utils/form-id.js';

/** DL#42 §Design 3: a thin wrapper; `runSubmission` returns every outcome. */
export const submitForm = makeJayAction('wixForms.submitForm')
    .withRequest()
    .withServices(WIX_FORMS_SERVICE)
    .withHandler(async (input: SubmitRequestInput, request, forms): Promise<SubmitFormResult> => {
        const hooks = hasService(WIX_FORMS_SUBMIT_HOOKS)
            ? getService(WIX_FORMS_SUBMIT_HOOKS)
            : undefined;
        const requestIdentity = resolveRequestIdentity(request.cookies);
        const { resolveClient, resolveIdentity } = identitySubmitDeps(requestIdentity);
        return runSubmission(input, {
            createSubmission: (formId, values, authorization) =>
                forms.createSubmission(formId, values, authorization),
            resolveClient,
            resolveIdentity,
            isSubmittableForm: (formId) => forms.isSubmittableForm(formId),
            unsupportedFieldsOf: async (formId) => {
                const listed = await forms.listForms();
                const form = listed.find((entry) => canonicalFormId(entry.id) === formId);
                return form?.unsupportedFields ?? [];
            },
            addressFieldsOf: (formId) => forms.addressFieldsOf(formId),
            learnedAddressFacts: forms.learnedAddressFacts(),
            hook: selectHook(hooks, input.formId ?? ''),
        });
    });
