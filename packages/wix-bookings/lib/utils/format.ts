import type { BookingServiceView, BookingSlotView, BookingServiceType } from '../types.js';

interface WixPrice {
    currency?: string;
    value?: string;
}

interface RawService {
    _id?: string;
    id?: string;
    name?: string;
    type?: BookingServiceType;
    description?: string;
    hidden?: boolean;
    payment?: {
        fixed?: { price?: WixPrice };
        options?: { online?: boolean; inPerson?: boolean };
    };
    schedule?: {
        availabilityConstraints?: { sessionDurations?: number[] };
    };
    form?: ServiceForm;
}

export interface ServiceForm {
    id?: string;
    _id?: string;
}

/**
 * The service's participant form id. The all-zero id is the site default "Booking form", a real
 * form read through Get Form like any other (DL #51 F4); '' means the service has no form at all.
 */
export function participantFormId(form: ServiceForm | undefined): string {
    return form?.id ?? form?._id ?? '';
}

export function formatPrice(service: RawService): string {
    const price = service.payment?.fixed?.price;
    if (!price?.value) {
        return 'Free';
    }
    const amount = parseFloat(price.value);
    return `${price.currency ?? ''} ${amount.toFixed(2)}`.trim();
}

export function formatDurationMinutes(service: RawService): string {
    const minutes = service.schedule?.availabilityConstraints?.sessionDurations?.[0];
    if (!minutes) {
        return '';
    }
    return `${minutes} min`;
}

/** The service's booking type; Wix omits it for appointments. One rule for listServices and listSlots (DL #66). */
export function serviceTypeOf(raw: { type?: string }): BookingServiceType {
    return (raw.type ?? 'APPOINTMENT') as BookingServiceType;
}

export function mapService(raw: RawService): BookingServiceView {
    const duration = formatDurationMinutes(raw);
    return {
        id: raw._id ?? raw.id ?? '',
        name: raw.name ?? 'Service',
        type: serviceTypeOf(raw),
        description: raw.description ?? '',
        priceLabel: formatPrice(raw),
        durationLabel: duration,
        formId: participantFormId(raw.form),
    };
}

export function createSlotId(resourceId: string, localStartDate: string): string {
    return `${resourceId}:${localStartDate}`;
}

export function formatSlotLabel(localStartDate: string): string {
    const date = new Date(localStartDate);
    return date.toLocaleString([], {
        weekday: 'short',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
    });
}

export function mapAppointmentSlot(slot: {
    scheduleId?: string;
    localStartDate?: string;
    localEndDate?: string;
}): BookingSlotView | null {
    if (!slot.scheduleId || !slot.localStartDate || !slot.localEndDate) {
        return null;
    }
    return {
        id: createSlotId(slot.scheduleId, slot.localStartDate),
        localStartDate: slot.localStartDate,
        localEndDate: slot.localEndDate,
        label: formatSlotLabel(slot.localStartDate),
        scheduleId: slot.scheduleId,
        serviceType: 'APPOINTMENT',
    };
}

export function mapClassSlot(slot: {
    eventInfo?: { eventId?: string };
    localStartDate?: string;
    localEndDate?: string;
}): BookingSlotView | null {
    const eventId = slot.eventInfo?.eventId;
    if (!eventId || !slot.localStartDate || !slot.localEndDate) {
        return null;
    }
    return {
        id: createSlotId(eventId, slot.localStartDate),
        localStartDate: slot.localStartDate,
        localEndDate: slot.localEndDate,
        label: formatSlotLabel(slot.localStartDate),
        eventId,
        serviceType: 'CLASS',
    };
}

export function localDateStr(date: Date): string {
    const pad = (number: number) => String(number).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/**
 * Format a Date as a local ISO-like string in the given IANA timezone.
 * Used for Wix availability APIs that expect fromLocalDate/toLocalDate in the user's timezone.
 */
export function localDateStrInTimeZone(date: Date, timeZone: string): string {
    const parts = new Intl.DateTimeFormat('en-US', {
        timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
    }).formatToParts(date);

    const read = (type: Intl.DateTimeFormatPartTypes) =>
        parts.find((part) => part.type === type)?.value ?? '00';
    const hour = read('hour') === '24' ? '00' : read('hour');

    return `${read('year')}-${read('month')}-${read('day')}T${hour}:${read('minute')}:${read('second')}`;
}

export function paymentPreferenceFromService(service: RawService): 'ONLINE' | 'OFFLINE' {
    const opts = service.payment?.options ?? {};
    if (opts.online && !opts.inPerson) {
        return 'ONLINE';
    }
    if (!opts.online && opts.inPerson) {
        return 'OFFLINE';
    }
    return 'ONLINE';
}
