/**
 * Readable Wix HTTP failures for deploy commands (DL #68).
 *
 * A 401/403 from Wix means the credentials were refused, not that the deploy is broken, and the
 * body is often a full HTML error page. These helpers turn both into a short, actionable line.
 */

/** Which credentials a call ran with, so the hint points at the right fix. */
export type WixCredentials =
    /** wix-server-client's server auth from config/.wix.yaml (API key, app or user token). */
    | 'site-config'
    /** The Wix CLI account token from `wix login` (~/.wix/auth/account.json). */
    | 'wix-login';

const MAX_BODY_CHARS = 300;

export function isAuthFailure(status: number): boolean {
    return status === 401 || status === 403;
}

/** Wix's identifiers for one failed call, for support and for finding the server log. */
export interface WixErrorDetails {
    requestId?: string;
    serverErrorCode?: string;
    /** Any `data` the error carries (e.g. `details.applicationError.data`), as JSON text. */
    data?: string;
}

const REQUEST_ID_HEADER = 'x-wix-request-id';

function isHtml(text: string): boolean {
    return /^<(!doctype|html|\?xml)/i.test(text);
}

/** First value under `key` anywhere in a parsed JSON value. */
function findKey(value: unknown, key: string): unknown {
    if (typeof value !== 'object' || value === null) return undefined;
    if (key in value) return (value as Record<string, unknown>)[key];
    for (const child of Object.values(value)) {
        const found = findKey(child, key);
        if (found !== undefined) return found;
    }
    return undefined;
}

function scalar(value: unknown): string | undefined {
    if (typeof value === 'string') return value || undefined;
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);
    return undefined;
}

function dataText(value: unknown): string | undefined {
    if (value === undefined || value === null) return undefined;
    if (typeof value === 'object' && Object.keys(value).length === 0) return undefined;
    return JSON.stringify(value);
}

/** The balanced `{...}` or `[...]` starting at `start`, or undefined. */
function balancedAt(text: string, start: number): string | undefined {
    const open = text[start];
    const close = open === '{' ? '}' : open === '[' ? ']' : undefined;
    if (!close) return undefined;
    let depth = 0;
    let inString: string | false = false;
    for (let i = start; i < text.length; i++) {
        const c = text[i];
        if (inString) {
            if (c === '\\') i++;
            else if (c === inString) inString = false;
        } else if (c === '"' || c === "'") inString = c;
        else if (c === open) depth++;
        else if (c === close && --depth === 0) return text.slice(start, i + 1);
    }
    return undefined;
}

/** Details embedded in an HTML error page (inline JSON or `key: value` text). */
function detailsFromHtml(html: string): WixErrorDetails {
    const field = (key: string) =>
        html.match(new RegExp(`["']?${key}["']?\\s*[:=]\\s*["']?([\\w.:-]+)`, 'i'))?.[1];
    const details: WixErrorDetails = {
        requestId: field('requestId'),
        serverErrorCode: field('serverErrorCode'),
    };
    // Quoted JSON (`"data":{...}`) or a JS object literal (`data: {...}`).
    const dataMatch = html.match(/(?<![\w$])["']?data["']?\s*:\s*(?=[{[])/);
    if (dataMatch?.index !== undefined) {
        const raw = balancedAt(html, dataMatch.index + dataMatch[0].length);
        if (raw) {
            try {
                details.data = dataText(JSON.parse(raw));
            } catch {
                details.data = raw.replace(/\s+/g, ' ');
            }
        }
    }
    return details;
}

/** requestId, serverErrorCode and data from a failed response's headers and body. */
export function extractErrorDetails(body: string, headers?: Headers): WixErrorDetails {
    const text = body.trim();
    let details: WixErrorDetails = {};
    if (isHtml(text)) {
        details = detailsFromHtml(text);
    } else if (text) {
        try {
            const json: unknown = JSON.parse(text);
            details = {
                requestId: scalar(findKey(json, 'requestId')),
                serverErrorCode: scalar(findKey(json, 'serverErrorCode')),
                data: dataText(findKey(json, 'data')),
            };
        } catch {
            // Plain text: nothing structured to pull out.
        }
    }
    const headerId = headers?.get(REQUEST_ID_HEADER) ?? undefined;
    const result: WixErrorDetails = {};
    const requestId = headerId || details.requestId;
    if (requestId) result.requestId = requestId;
    if (details.serverErrorCode) result.serverErrorCode = details.serverErrorCode;
    if (details.data) result.data = truncate(details.data);
    return result;
}

function truncate(text: string): string {
    return text.length > MAX_BODY_CHARS ? `${text.slice(0, MAX_BODY_CHARS)}…` : text;
}

/** A response body fit for one log line: HTML error pages are dropped, long text is cut. */
export function summarizeBody(body: string): string {
    const text = body.trim();
    if (!text || isHtml(text)) return '';
    return truncate(text.replace(/\s+/g, ' '));
}

/** `HTTP 403 (requestId: …, serverErrorCode: …, data: …)` plus the summarized body, if any. */
export function describeHttpFailure(
    response: { status: number; headers?: Headers },
    body: string,
): string {
    const { requestId, serverErrorCode, data } = extractErrorDetails(body, response.headers);
    const parts = [
        requestId && `requestId: ${requestId}`,
        serverErrorCode && `serverErrorCode: ${serverErrorCode}`,
        data && `data: ${data}`,
    ].filter(Boolean);
    const head = parts.length
        ? `HTTP ${response.status} (${parts.join(', ')})`
        : `HTTP ${response.status}`;
    const summary = summarizeBody(body);
    return summary ? `${head} ${summary}` : head;
}

/** What to do about a 401/403, for the credentials the call ran with. */
export function authFailureHint(status: number, credentials: WixCredentials): string {
    const refused = status === 401 ? 'invalid or expired' : 'missing a permission this call needs';
    if (credentials === 'wix-login') {
        return (
            `Wix refused the \`wix login\` token (HTTP ${status}: ${refused}). ` +
            'Run `wix login` again, with an account that has access to this app and site.'
        );
    }
    return (
        `Wix refused the server credentials in config/.wix.yaml (HTTP ${status}: ${refused}). ` +
        'For apiKeyStrategy, create an API key with the needed permissions for this site and put it in ' +
        'config/.wix.yaml; for userTokenStrategy, run `wix login` again and refresh the token.'
    );
}
