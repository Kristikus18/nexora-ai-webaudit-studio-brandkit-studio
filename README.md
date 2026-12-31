# WebAudit Studio

A privacy-focused static HTML source audit. Open `index.html`, paste source or choose a saved HTML file, and run the audit. Try the built-in sample first.

Checks title, description, H1 count, skipped heading levels, missing image alt attributes, document language, viewport declaration, canonical declaration, and potential unlabeled form fields. Export a CSV report.

No backend or paid API required. For a website you are authorized to audit, use View Page Source and copy the HTML or save source as a file.

## Limitations
This is a heuristic source audit, not a crawler, search ranking predictor, rendered DOM test, Lighthouse measurement or WCAG conformance checker. Presence of an attribute does not establish semantic quality. JavaScript-generated content is not evaluated. Empty alt text may be correct for decorative images. The percentage counts basic checks, not a universal SEO score.

## Roadmap
- Live URL fetching through a secure opt-in local service.
- Multi-page crawl, duplicate metadata checks, and structured data extraction.
- More complete accessible-name checks and integration testing.

MIT license.
