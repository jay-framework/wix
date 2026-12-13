/**
 * Server-only: sanitizes merchant-authored catalog HTML before it enters an `html-string`
 * ViewState field (Design Log #73). Imported through `@jay-framework/wix-utils/sanitize`
 * from slow-render code only, so `sanitize-html` stays out of client bundles.
 */
import sanitizeHtml from 'sanitize-html';
import { decodeHTML } from 'entities';

const NON_TEXT_TAGS = [
    'script',
    'style',
    'textarea',
    'option',
    'noscript',
    'iframe',
    'object',
    'embed',
];

const BLOCK_TAGS = ['p', 'br', 'div', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote'];

/**
 * Everything Wix rich content produces for normal formatting (DL #73 follow-up 2026-12-13).
 * Wix already cleans descriptions on save; this is a second layer that removes only
 * what can run code, so the merchant's design is unchanged.
 */
const RICH_TEXT_TAGS = [
    ...BLOCK_TAGS,
    'hr',
    'span',
    'strong',
    'b',
    'em',
    'i',
    'u',
    's',
    'sub',
    'sup',
    'pre',
    'code',
    'ul',
    'ol',
    'table',
    'thead',
    'tbody',
    'tfoot',
    'tr',
    'th',
    'td',
    'caption',
    'colgroup',
    'col',
    'a',
    'img',
    'figure',
    'figcaption',
];

const PRESENTATIONAL_ATTRIBUTES = ['style', 'class', 'dir', 'align', 'valign', 'title', 'lang'];
const TABLE_CELL_ATTRIBUTES = ['colspan', 'rowspan', 'scope', 'width', 'height'];

const LINK_REL_WHEN_TARGET = 'noopener noreferrer';
const SAFE_LINK_URL = /^(https?|mailto|tel):/i;
const SAFE_IMAGE_URL = /^https?:/i;
const UNSAFE_STYLE = /expression\s*\(|url\s*\(\s*['"]?(?!https?:)/i;

const removeAttribute = (attribs: sanitizeHtml.Attributes, name: string) => {
    const { [name]: _removed, ...rest } = attribs;
    return rest;
};

/** Strips control characters, whitespace, CSS escapes and comments that hide a scheme or keyword. */
const normalizeForCheck = (value: string) =>
    value.replace(/[\u0000-\u0020\u007f\\]/g, '').replace(/\/\*.*?\*\//g, '');

const isSafeSrcset = (srcset: string) =>
    srcset
        .split(',')
        .every((candidate) => SAFE_IMAGE_URL.test(candidate.trim().split(/\s+/)[0] ?? ''));

/**
 * Drops a URL or style that could run code. Attribute values arrive entity-decoded.
 * Relative URLs are dropped too: only absolute http(s), mailto and tel links are kept.
 */
function removeUnsafeValues(attribs: sanitizeHtml.Attributes): sanitizeHtml.Attributes {
    let safe = attribs;
    if (safe.href !== undefined && !SAFE_LINK_URL.test(normalizeForCheck(safe.href)))
        safe = removeAttribute(safe, 'href');
    if (safe.src !== undefined && !SAFE_IMAGE_URL.test(normalizeForCheck(safe.src)))
        safe = removeAttribute(safe, 'src');
    if (safe.srcset !== undefined && !isSafeSrcset(safe.srcset))
        safe = removeAttribute(safe, 'srcset');
    if (safe.style !== undefined && UNSAFE_STYLE.test(normalizeForCheck(safe.style)))
        safe = removeAttribute(safe, 'style');
    return safe;
}

/**
 * A link that opens a new browsing context gets `rel="noopener noreferrer"`.
 * The forced value replaces any merchant `rel` (e.g. `nofollow`) — accepted in DL #73.
 */
const removeUnsafeAndAddNoopener: sanitizeHtml.Transformer = (tagName, attribs) => {
    const safe = removeUnsafeValues(attribs);
    if (!safe.target) return { tagName, attribs: safe };
    return { tagName, attribs: { ...safe, rel: LINK_REL_WHEN_TARGET } };
};

const CATALOG_HTML_OPTIONS: sanitizeHtml.IOptions = {
    allowedTags: RICH_TEXT_TAGS,
    allowedAttributes: {
        '*': PRESENTATIONAL_ATTRIBUTES,
        a: ['href', 'target', 'rel'],
        img: ['src', 'srcset', 'alt', 'width', 'height'],
        td: TABLE_CELL_ATTRIBUTES,
        th: TABLE_CELL_ATTRIBUTES,
        col: ['span', 'width'],
        colgroup: ['span', 'width'],
        table: ['width', 'border', 'cellpadding', 'cellspacing'],
        ol: ['start', 'type'],
        li: ['value'],
    },
    allowedSchemes: ['http', 'https', 'mailto', 'tel'],
    allowedSchemesByTag: { img: ['http', 'https'] },
    allowedSchemesAppliedToAttributes: ['href', 'src', 'srcset'],
    allowProtocolRelative: false,
    selfClosing: ['img', 'br', 'hr', 'col'],
    nonTextTags: NON_TEXT_TAGS,
    disallowedTagsMode: 'discard',
    transformTags: { '*': removeUnsafeAndAddNoopener },
};

const PLAIN_TEXT_OPTIONS: sanitizeHtml.IOptions = {
    allowedTags: BLOCK_TAGS,
    allowedAttributes: {},
    nonTextTags: NON_TEXT_TAGS,
    disallowedTagsMode: 'discard',
};

/** Rich text safe to bind to an `html-string` tag. */
export function sanitizeCatalogHtml(html: string | null | undefined): string {
    if (!html) return '';
    return sanitizeHtml(html, CATALOG_HTML_OPTIONS);
}

/** Plain text (no markup, entities decoded) for values such as the SEO meta description. */
export function htmlToPlainText(html: string): string {
    const blocksOnly = sanitizeHtml(html, PLAIN_TEXT_OPTIONS);
    const spaced = blocksOnly.replace(/<[^>]*>/g, ' ');
    // `\s` also matches U+00A0, so a decoded `&nbsp;` collapses too.
    return decodeHTML(spaced).replace(/\s+/g, ' ').trim();
}
