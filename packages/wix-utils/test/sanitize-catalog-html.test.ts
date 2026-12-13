/**
 * Catalog HTML (product descriptions) is external input rendered raw through `html-string`.
 * Expected outputs follow the sanitizer settings in Design Log #73.
 */
import { describe, expect, it } from 'vitest';
import { htmlToPlainText, sanitizeCatalogHtml } from '../lib/sanitize-catalog-html';

describe('sanitizeCatalogHtml', () => {
    it('removes onerror from img', () => {
        expect(sanitizeCatalogHtml('<img src="https://x/a.png" onerror=alert(1)>')).toBe(
            '<img src="https://x/a.png" />',
        );
    });

    it('removes uppercase ONERROR', () => {
        expect(sanitizeCatalogHtml('<img src="https://x/a.png" ONERROR=alert(1)>')).toBe(
            '<img src="https://x/a.png" />',
        );
    });

    it('removes svg onload (svg discarded, children kept)', () => {
        expect(sanitizeCatalogHtml('<svg onload=alert(1)><p>a</p></svg>')).toBe('<p>a</p>');
    });

    it('removes script tags', () => {
        expect(sanitizeCatalogHtml('<p>a</p><script>alert(1)</script>')).toBe('<p>a</p>');
    });

    it('removes script inside text', () => {
        expect(sanitizeCatalogHtml('<p>a<script>alert(1)</script>b</p>')).toBe('<p>ab</p>');
    });

    it('removes iframe with its content', () => {
        expect(sanitizeCatalogHtml('<p>a</p><iframe src="https://evil">x</iframe>')).toBe(
            '<p>a</p>',
        );
    });


    it('drops protocol-relative src', () => {
        expect(sanitizeCatalogHtml('<img src="//evil.com/a.png">')).toBe('<img />');
    });

    it('drops relative href', () => {
        expect(sanitizeCatalogHtml('<a href="/shoes">x</a>')).toBe('<a>x</a>');
    });

    it('keeps tel: and mailto: links', () => {
        expect(sanitizeCatalogHtml('<a href="tel:+123">t</a><a href="mailto:a@b.c">m</a>')).toBe(
            '<a href="tel:+123">t</a><a href="mailto:a@b.c">m</a>',
        );
    });

    it('drops mixed-case and padded javascript: href', () => {
        expect(sanitizeCatalogHtml('<a href="  JaVaScRiPt:alert(1)">x</a>')).toBe('<a>x</a>');
    });

    it('drops javascript: href with a control character', () => {
        expect(sanitizeCatalogHtml('<a href="java\u0001script:alert(1)">x</a>')).toBe('<a>x</a>');
    });

    it('drops decimal-entity javascript: href', () => {
        expect(
            sanitizeCatalogHtml('<a href="&#106;&#97;&#118;&#97;script:alert(1)">x</a>'),
        ).toBe('<a>x</a>');
    });

    it('drops vbscript: href', () => {
        expect(sanitizeCatalogHtml('<a href="vbscript:msgbox(1)">x</a>')).toBe('<a>x</a>');
    });

    it('drops a javascript: candidate in srcset', () => {
        expect(sanitizeCatalogHtml('<img srcset="javascript:alert(1) 1x">')).toBe('<img />');
    });

    it('removes svg script with its content', () => {
        expect(sanitizeCatalogHtml('<svg><script>alert(1)</script></svg><p>a</p>')).toBe(
            '<p>a</p>',
        );
    });

    it('removes noscript mXSS payload', () => {
        expect(
            sanitizeCatalogHtml('<noscript><p title="</noscript><img src=x onerror=alert(1)>">'),
        ).toBe('');
    });

    it('removes object, embed and form controls', () => {
        expect(
            sanitizeCatalogHtml(
                '<object data="https://x">o</object><embed src="https://x"><form action="https://x"><input value="v"><button>b</button></form><p>a</p>',
            ),
        ).toBe('b<p>a</p>');
    });

    it('removes base, meta, link and style elements', () => {
        expect(
            sanitizeCatalogHtml(
                '<base href="https://x"><meta http-equiv="refresh" content="0"><link rel="stylesheet" href="https://x"><style>p{}</style><p>a</p>',
            ),
        ).toBe('<p>a</p>');
    });

    it('drops a style with expression()', () => {
        expect(sanitizeCatalogHtml('<p style="width:expression(alert(1))">a</p>')).toBe('<p>a</p>');
    });

    it('drops a style with url(javascript:)', () => {
        expect(sanitizeCatalogHtml('<p style="background:url(javascript:alert(1))">a</p>')).toBe(
            '<p>a</p>',
        );
    });

    it('returns an empty string for null and undefined', () => {
        expect(sanitizeCatalogHtml(null)).toBe('');
        expect(sanitizeCatalogHtml(undefined)).toBe('');
    });

    it('replaces an existing rel with noopener noreferrer when target is set', () => {
        expect(
            sanitizeCatalogHtml('<a href="https://x" target="_blank" rel="nofollow">x</a>'),
        ).toBe('<a href="https://x" target="_blank" rel="noopener noreferrer">x</a>');
    });

    it('adds rel on target', () => {
        expect(sanitizeCatalogHtml('<a href="https://x" target="_blank">x</a>')).toBe(
            '<a href="https://x" target="_blank" rel="noopener noreferrer">x</a>',
        );
    });

    it('keeps rel untouched when there is no target', () => {
        expect(sanitizeCatalogHtml('<a href="https://x" rel="nofollow">x</a>')).toBe(
            '<a href="https://x" rel="nofollow">x</a>',
        );
    });

    it('drops javascript: href', () => {
        expect(sanitizeCatalogHtml('<a href="javascript:alert(1)">x</a>')).toBe('<a>x</a>');
    });

    it('drops entity-obfuscated scheme', () => {
        expect(sanitizeCatalogHtml('<a href="java&#x09;script:alert(1)">x</a>')).toBe('<a>x</a>');
    });

    it('drops data: img', () => {
        expect(sanitizeCatalogHtml('<img src="data:image/svg+xml,<svg onload=alert(1)>">')).toBe(
            '<img />',
        );
    });

    it('drops javascript: img src and onerror together', () => {
        expect(
            sanitizeCatalogHtml(
                `<p>Nice</p><img src="javascript:alert(1)" onerror="document.title='XSS'">`,
            ),
        ).toBe('<p>Nice</p><img />');
    });

    it('closes malformed tags', () => {
        expect(sanitizeCatalogHtml('<p><strong>Hi')).toBe('<p><strong>Hi</strong></p>');
    });

    it('keeps formatting', () => {
        expect(sanitizeCatalogHtml('<p><strong>Hi</strong></p>')).toBe(
            '<p><strong>Hi</strong></p>',
        );
    });
});

/**
 * Bug: the sanitizer stripped normal merchant formatting, so descriptions looked different.
 * Found in: Design Log #73, follow-up 2026-12-13 (live QA showed a bold span losing its style).
 * Expected: inline style, class, tables (with colspan, rowspan, scope) and figure are kept.
 * Actual: style and class are dropped and table tags are discarded, so a size chart
 * renders as "SizeChestM96".
 */
describe('sanitizeCatalogHtml keeps normal formatting', () => {
    it('keeps inline style', () => {
        const html = '<p style="color:red;font-size:30px">Soft wool</p>';
        expect(sanitizeCatalogHtml(html)).toBe(html);
    });

    it('keeps a size-chart table with its structure', () => {
        const html =
            '<table><caption>Sizes</caption><thead><tr><th scope="col">Size</th><th scope="col">Chest</th></tr></thead><tbody><tr><td>M</td><td>96</td></tr></tbody></table>';
        expect(sanitizeCatalogHtml(html)).toBe(html);
    });

    it('keeps colspan, rowspan, class and figure', () => {
        const html =
            '<figure class="hero"><img src="https://x/a.png" alt="Vase" /><figcaption>Vase</figcaption></figure><table><tr><td colspan="2" rowspan="1">Fits</td></tr></table>';
        expect(sanitizeCatalogHtml(html)).toBe(html);
    });

    it('keeps headings, hr, sub, sup, pre, code and dir', () => {
        const html =
            '<h3 dir="rtl">Care</h3><hr /><p>H<sub>2</sub>O and m<sup>2</sup></p><pre><code>x</code></pre>';
        expect(sanitizeCatalogHtml(html)).toBe(html);
    });
});

describe('htmlToPlainText', () => {
    it('plain text for SEO', () => {
        expect(htmlToPlainText('<p>Nice <b>shoe</b></p>')).toBe('Nice shoe');
    });

    it('plain text decodes entities, spaces block tags', () => {
        expect(
            htmlToPlainText(
                '<p>Fish &amp; chips</p><p>Size&nbsp;M</p><ul><li>a</li><li>b</li></ul>',
            ),
        ).toBe('Fish & chips Size M a b');
    });

    it('plain text drops script content', () => {
        expect(htmlToPlainText('<p>a</p><script>alert(1)</script>')).toBe('a');
    });
});
