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

const GLOBAL_ATTRIBUTES = [
    'style',
    'class',
    'dir',
    'align',
    'valign',
    'title',
    'lang',
    'id',
    'role',
    'aria-*',
];
const TABLE_CELL_ATTRIBUTES = ['colspan', 'rowspan', 'scope', 'width', 'height'];

const LINK_REL_WHEN_TARGET = 'noopener noreferrer';
const LINK_SCHEMES = ['http', 'https', 'mailto', 'tel'];
const IMAGE_SCHEMES = ['http', 'https'];
/** A scheme is anything before the first `:` that comes before any `/`, `?` or `#`. */
const URL_SCHEME = /^([^/?#]*):/;
const CSS_ESCAPE = /\\(?:([0-9a-f]{1,6})[ \t\n\r\f]?|([\s\S]))/gi;
const CSS_COMMENT = /\/\*[\s\S]*?(\*\/|$)/g;
const CSS_URL = /url\(\s*(['"]?)([^'")]*)/gi;
const CSS_EXPRESSION = /expression\s*\(/i;

const removeAttribute = (attribs: sanitizeHtml.Attributes, name: string) => {
    const { [name]: _removed, ...rest } = attribs;
    return rest;
};

/** Strips control characters and whitespace, which browsers ignore inside a URL scheme. */
const stripIgnoredCharacters = (value: string) => value.replace(/[\u0000- \u007f]/g, '');

/**
 * A URL is safe when it has no scheme (relative, `#fragment`, `?query`, `//host`)
 * or one of the allowed schemes. The value is checked after removing characters
 * browsers ignore, so an obfuscated scheme is never mistaken for a relative URL.
 */
function isSafeUrl(url: string, allowedSchemes: string[]): boolean {
    const scheme = URL_SCHEME.exec(stripIgnoredCharacters(url))?.[1];
    return scheme === undefined || allowedSchemes.includes(scheme.toLowerCase());
}

const isSafeSrcset = (srcset: string) =>
    srcset
        .split(',')
        .every((candidate) => isSafeUrl(candidate.trim().split(/\s+/)[0] ?? '', IMAGE_SCHEMES));

/** Decodes CSS escapes per CSS Syntax: `\` + 1–6 hex digits (+ one space) or `\` + any character. */
const decodeCssEscapes = (css: string) =>
    css.replace(CSS_ESCAPE, (_match, hex: string | undefined, literal: string | undefined) =>
        hex === undefined ? literal! : String.fromCodePoint(parseInt(hex, 16) || 0xfffd),
    );

function isSafeStyle(style: string): boolean {
    const css = decodeCssEscapes(style).replace(CSS_COMMENT, '');
    if (CSS_EXPRESSION.test(css)) return false;
    return [...css.matchAll(CSS_URL)].every(([, , target]) => isSafeUrl(target, IMAGE_SCHEMES));
}

/** Drops a URL or style that could run code. Attribute values arrive entity-decoded. */
function removeUnsafeValues(attribs: sanitizeHtml.Attributes): sanitizeHtml.Attributes {
    let safe = attribs;
    if (safe.href !== undefined && !isSafeUrl(safe.href, LINK_SCHEMES))
        safe = removeAttribute(safe, 'href');
    if (safe.src !== undefined && !isSafeUrl(safe.src, IMAGE_SCHEMES))
        safe = removeAttribute(safe, 'src');
    if (safe.srcset !== undefined && !isSafeSrcset(safe.srcset))
        safe = removeAttribute(safe, 'srcset');
    if (safe.style !== undefined && !isSafeStyle(safe.style)) safe = removeAttribute(safe, 'style');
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
        '*': GLOBAL_ATTRIBUTES,
        a: ['href', 'target', 'rel', 'name'],
        img: ['src', 'srcset', 'alt', 'width', 'height'],
        td: TABLE_CELL_ATTRIBUTES,
        th: TABLE_CELL_ATTRIBUTES,
        col: ['span', 'width'],
        colgroup: ['span', 'width'],
        table: ['width', 'border', 'cellpadding', 'cellspacing'],
        ol: ['start', 'type'],
        li: ['value'],
    },
    allowedSchemes: LINK_SCHEMES,
    allowedSchemesByTag: { img: IMAGE_SCHEMES },
    allowedSchemesAppliedToAttributes: ['href', 'src', 'srcset'],
    allowProtocolRelative: true,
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
