# SubnetIQ

Interactive IPv4 subnet calculator and designer for Azure, AWS, Google Cloud and
traditional networks. No framework, no backend, no build step during development.

Status: **Phase 2** — calculator, interactive designer and distribution view.
Full plan in [`Multi-Cloud_Subnet_Planner_Proposal.md`](Multi-Cloud_Subnet_Planner_Proposal.md).

## Running it

```bash
npm install
npm run dev      # http://127.0.0.1:5173
npm test         # unit and property tests
npm run build    # dist/subnetiq.html — one offline file
```

`npm run dev` serves the repo root. The browser loads `src/*.js` directly as ES
modules; there is no bundler and no transpiler in the development loop.

### Why there is a build step at all

ES modules cannot load over `file://` — the browser blocks them with a CORS
error. The proposal promises both "split the logic into modules" and "open the
file locally with no internet connection", and those conflict. `npm run build`
resolves it by inlining the CSS and JS into a single `dist/subnetiq.html` that
works from a file share, a USB stick or an email attachment.

`tools/build.mjs` is a concatenator, not a bundler. It understands only the
module syntax this project uses (static named imports and exports) and throws
rather than emit a silently broken file.

## Layout

| Path | Responsibility |
| --- | --- |
| `index.html` | Interface |
| `src/styles.css` | Responsive layout, light and dark themes |
| `src/app.js` | DOM wiring and application state |
| `src/cidr-engine.js` | IPv4 and CIDR maths — pure, no DOM, no cloud knowledge |
| `src/cloud-rules.js` | Provider reserved-address rules and prefix limits (data) |
| `src/design-model.js` | Saved-design document, validation and migration |
| `src/subnet-engine.js` | Division, merging, totals and overlap detection over a design tree |
| `src/history.js` | Undo/redo over immutable snapshots |
| `src/visualization.js` | Proportional distribution bar (inline SVG) |
| `schema/design.v1.schema.json` | JSON Schema for the saved-design document |
| `tools/dev-server.mjs` | Zero-dependency static server |
| `tools/build.mjs` | Single-file offline build |
| `test/` | Vitest suites: unit, seeded property, and a jsdom smoke test that loads the real `index.html` |

## Two rules the designer rests on

**Every tree operation is immutable.** `subnet-engine.js` returns a new root with
structural sharing rather than mutating in place. That is what makes undo/redo a
plain list of snapshots with a cursor (`history.js`) instead of a set of inverse
operations that has to be kept in step with every new feature — and it means a
stale reference can never silently alias live state.

**The distribution bar colours by subnet size, not by subnet identity.** Identity
would mean cycling categorical hues once a design has more than a handful of
subnets, which is never correct. Size is the magnitude a reader actually takes
off the bar; identity is carried by the direct labels, the tooltip and the table.
Both ramps are single-hue sequential and were checked with a palette validator
against this application's own light and dark surfaces, so the steps are
monotone in lightness, visibly separated, and clear the contrast floor against
the surface they sit on. A subnet the provider would reject is drawn in the
reserved status colour *and* carries a `!` glyph, so the state never rests on
colour alone.

## The one rule in the calculation engine

**An IPv4 address is a plain Number holding an unsigned 32-bit value.** Never a
signed int32, never a string, never BigInt.

JavaScript's bitwise operators coerce to *signed* int32 and shift counts are
taken mod 32, which silently corrupts CIDR maths:

```js
parseInt('192.168.1.1') | 0   // negative — compares wrong against other addresses
0xFFFFFFFF << 32              // 0xFFFFFFFF, not 0 — every /0 calculation breaks
1 << 32                       // 1
```

So, throughout `src/cidr-engine.js`: every bitwise expression ends in `>>> 0`,
masks come from the `MASKS` lookup table rather than a computed shift, and sizes
use ordinary arithmetic. `test/cidr-engine.test.js` has a dedicated
"signed-int32 trap" suite that fails loudly if this regresses.

## Provider data and verification

Reserved-address counts are not a constant — and neither are the supported
subnet sizes:

| Provider | Reserved per subnet | Supported range | Verified |
| --- | ---: | --- | --- |
| Traditional IPv4 | 2 | /0 – /32 | yes |
| Microsoft Azure | 5 | /2 – /29 | yes — [Microsoft Learn](https://learn.microsoft.com/azure/networking/design-guide/ip-planning#azure-reserved-addresses), 2026-12-23 |
| AWS | 5 | /16 – /28 | **not yet** |
| Google Cloud | 4 | /8 – /29 | **not yet** |

Every entry in `src/cloud-rules.js` carries a `verification` block, and anything
unverified is surfaced in the interface rather than hidden. Before release,
confirm the AWS and GCP figures against first-party documentation — in
particular Google's second-to-last-address reservation, which has changed over
time.

IPv6 is out of scope for v1.

## Roadmap

| Phase | Deliverable | Status |
| --- | --- | --- |
| 0 | Scaffold, address representation, design schema freeze | done |
| 1 | CIDR calculator and multi-cloud comparison | done |
| 2 | Interactive split/merge, undo/redo, SVG visualisation, overlap detection | done |
| 3 | VLSM allocator | next |
| 4 | Cloud-specific service rules |  |
| 5 | Landing Zone planning and IaC export |  |
| 6 | Accessibility, single-file polish, deployment |  |
