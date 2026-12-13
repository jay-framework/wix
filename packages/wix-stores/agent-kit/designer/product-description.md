# Product description HTML

`description` and `infoSections.plainDescription` on the product page are `html-string`: they render as HTML.
They hold merchant-authored catalog HTML, which is external input. **The plugin sanitizes them on the server in the slow phase**, before they reach the page:

Wix already cleans descriptions when they are saved. This is a second layer: it removes only what can run code, so normal formatting looks the same as in the Wix dashboard.

- Kept: text and structure tags (`p, br, hr, div, span, h1-h6, strong, b, em, i, u, s, sub, sup, blockquote, pre, code, ul, ol, li`), tables (`table, thead, tbody, tfoot, tr, th, td, caption, colgroup, col` with `colspan`, `rowspan`, `scope`), `figure`, `figcaption`, `a` and `img`.
- Kept on every allowed tag: `style`, `class`, `dir`, `align`, `valign`, `title`, `lang`, `id`, `role` and `aria-*`.
- Links keep `href` (relative, `#fragment`, `?query`, `//host`, or `http`, `https`, `mailto`, `tel`), `target`, `rel` and `name`. A link with a `target` always gets `rel="noopener noreferrer"`.
- Images keep `src` and `srcset` (relative, `//host`, or `http`/`https`; no `data:`), `alt`, `width` and `height`.
- Removed: every other tag (`script`, `style`, `iframe`, `object`, `embed`, `form`, `input`, `button`, `base`, `meta`, `link`, `svg`, ...), all `on*` handlers, any URL with another scheme (`javascript:`, `vbscript:`, `data:`, ..., including ones hidden with entities or control characters), and a `style` value containing `expression(` or a `url(` with another scheme (checked after decoding CSS escapes and removing comments). The content of `script, style, textarea, option, noscript, iframe, object, embed` is removed too.
- The SEO `<meta name="description">` is plain text.

Merchant inline styles and classes reach the page. Style the surroundings with CSS on the description's container (for example `.description table { … }`), and expect merchant formatting inside it.

## Acknowledging `HTML-STRING-TRUST`

`jay-stack validate` warns `HTML-STRING-TRUST` on every `html-string` binding. These two are already sanitized, so acknowledge them **once per page** in the page's validation script. Use your own headless key (here `productPage`):

```html
<script type="application/jay-validations">
    jay-stack:
        allow-html-string:
            - "productPage.description" # sanitized at source by wix-stores
            - "productPage.infoSections.plainDescription" # sanitized at source by wix-stores
</script>
```

List only these tags. **Never bind other user input to an `html-string` tag**: put it in a `string` tag, and Jay will escape it.
