# Vendored cheerio-select

`cheerio-select@2.1.0` is coupled to the vulnerable `css-select@5` / `domutils@3`
/ `css-what@6` stack. Upstream `master` (commit
`1e639953bb5c909173f3ddf22210a0a18e782361`) has migrated it to the patched
`css-select@7` / `domutils@4` / `css-what@8` stack, but that version has not been
published to npm yet.

This directory contains those upstream `src/` and `LICENSE` files, compiled to
`lib/` (CommonJS) and `lib/esm/` (ES modules) with the project TypeScript
compiler. `package.json` is trimmed to the runtime metadata and marks the
compatibility version as `2.1.1` so it satisfies Cheerio's `^2.1.0` range.
