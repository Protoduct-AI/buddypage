# Empty stand-in for elkjs

Mermaid depends on [elkjs](https://github.com/kieler/elkjs) (EPL-2.0 OR GPL-3.0-or-later) for its optional "elk"
layout. SPEC v07 4.8 P6 (and v08 X15) decided to leave ELK out of what we distribute, so the root `package.json`
overrides `elkjs` with this folder and nothing from the real package is installed.

`packages/content/build.ts` also replaces Mermaid's lazily loaded ELK chunk with a module that throws, and fails the
build if anything still imports `elkjs`. Diagrams that ask for `layout: elk` show an error instead of rendering.
`scripts/bundle-licenses.ts` checks that the installed `elkjs` is this stand-in.
