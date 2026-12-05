# Contract open questions

Section numbers refer to the [platform contract](contract.md).

Decided in this version:

- The product id is the manifest `name` (§1.4). The product's message and tool namespaces are
  that name; the manifest has no separate fields for them.
- Each product has one mount point, under `/<name>` (§1.2). A product with its own React root
  and router mounted there works in a browser, with the shell coordinating the two routers
  (§1.2, verified in B2a).
- Runtime modes say where the app is presented; backend differences are `features` (§1.2).
- Storage keys are `od.<name>.v<schemaVersion>.<key>` (§2, `storage@1`).
- The two differences from the desktop host contract stay (§1.3).
- Motion keeps all of its pages during the pilot
  ([Motion's migration](motion-migration.md#2-urls)), and the settings page's MCP section only
  links to Motion's MCP setup page (§2, `chrome@1`).
- **`common` messages.** There is no `common` mechanism during the pilot; products keep the
  common strings they need (§8). Decided again when Game joins.
- **Navigation labels** are written per locale in the manifest, `od.app.nav[].label_i18n`, with
  `label` as the source text (§1.1). The shell shows them without loading the product.
- **`features`** are set per product and environment in the registry entry, published by
  `/__od/registry` and passed as `env.features`; values are booleans, keys are named by the
  product that reads them (§1.2). The shell's own settings (`home`, `links`) live in the same
  registry file but outside this package, so changing them is no change to the contract.
- **The React entry and trackers.** `useShellSdk()` gives React components the SDK built from the
  shell's capability list; `ShellProviderProps.sdk` passes one in. A tracker created once sends
  through the mount connected when a call runs; a product that runs several mounts at once
  creates one tracker per mount ([Using capabilities](using-capabilities.md#from-react)).
- **`/`** leads to the registry's `home` (`/motion/explore` during the pilot); without one, or
  when it leads into a product that is not enabled, to the first enabled product that can
  load, else the first enabled product. The settings page's MCP link comes from the
  registry's `links` ([the shell](shell.md#registry)).
- **Redirects** of old URLs are a data file in this repository, `registry/redirects.json`,
  run by the shell's generic matcher. Old links on `/` with a query string or a hash go to
  `/motion/` as they are, and Motion reads them
  ([Motion's migration](motion-migration.md#2-urls)).
- **Styles.** The shell alone carries a preflight and the design system's base styles, in the
  first layer, `od`; products carry no preflight and need no class prefix; the shell's classes
  start with `od-` (§4).
- **Theme.** The shell owns the theme and the tokens. It writes `data-od-ui` and `data-theme`
  (`light` or `dark`, never absent; `paper` is retired) on `<html>`, and defines the tokens,
  `--od-*` with `--motion-*` aliases until B3 is done, under `:where([data-od-ui])`. It keeps
  the preference and owns `theme-color` and `color-scheme`; `web` defaults to `dark`,
  `embedded` follows the system. Products read `data-theme`, never write it, keep their own
  markers on their mount root and open the switch with `openSettings({ section:
  "appearance" })`; no `theme@1` (§4).
- **Portals** stay inside the product's mount element, never in `document.body` (§4).
- **The `od` layer** is the shell's alone: products never declare it or write into it (§4).
- **Reloads.** Only the shell reloads the page (§4).

Still open, with the step that has to settle each one and the current leaning:

1. **Motion's analytics series** (§1.4). Settle in B3. Whether Motion needs
   `od.tracking.product` to continue its series depends on how its current events record the
   product on the server; B3 checks that first. Motion's tracker sends no product field today,
   so the server probably derives it from the endpoint (not verified).
2. **Tracker receipts** ([Motion's migration](motion-migration.md#1-moving-off-the-shell-modules)).
   Settle in B3. The tracker maps the shell's answers to Motion's old receipts; the alternative
   is an optional field in the `tracking@1` results that carries the receipt. Leaning: keep the
   mapping, and close this once B3 confirms that no Motion code depends on the receipt values;
   a search found only code that waits for the promise.

Not verified yet: a product that brings its own router and React root through `mount()` has run
in a browser only with build-time composition (B2a: the product is a package in the shell's
build). Under module federation (S3 verified remote components under the host's router) it has
not run. This needs a run, not a decision: B4 adds a minimal case, a remote module that exports
`mount`, or B7 runs it.
