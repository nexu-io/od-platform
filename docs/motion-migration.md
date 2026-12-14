# Motion's migration to the platform

How Motion moves onto the platform contract ([`contract.md`](contract.md)): its imports of the
shell's modules (§1), its URLs (§2) and its theme (§3). Motion makes the changes in B3; the
shell's side of the URL move (the redirects) is built in B2. Motion's manifest is
`packages/contracts/examples/motion.open-design.json`.

Unpublished drafts of the contract had two namespace fields, `od.app.i18n.namespace` and
`od.tools.namespace`. They were removed before the first release: a product's message and tool
namespaces are its `name`. A manifest that still has them is valid; negotiation lists them in
`ignoredFields`.

## 1. Moving off the shell modules

The S2 survey of what Motion imports from the shell classed eight symbols as mechanical
replacements, 166 import sites in Motion's code. The platform replaces them with
`@opendesignai/shell-sdk/react`, a subpath of the SDK package (decided):

- React is a peer dependency (`react` `^19`, optional for products that do not import this
  entry); the build keeps React out of the package and fails if it would bundle it.
- The adapters keep the old signatures, so each import site changes its path and nothing else,
  except where code passes `trackMotion` or `send` as a value or wraps them in a function
  generic in the event: three type annotations in Motion, listed under "Passing `trackMotion`
  and `send` as values" below.
- Every adapter reaches the shell through `MountContext.bridge` and the core SDK. None imports
  shell code, and none writes `<html lang>`, `document.title`, `<meta>` tags or storage
  ([contract §4](contract.md#4-global-side-effects)).
- The package names no product. Where an old symbol carries a product name (`trackMotion`), the
  entry exports a factory, and the product binds it under the old name with one line.

The product writes one module that makes those bindings, and points its imports at it:

```ts
// The product's shell module (Motion: written in B3).
import { createI18n, createTracker } from "@opendesignai/shell-sdk/react";
import * as messages from "./i18n/messages"; // the product's own catalog, unchanged
import type { EventFields } from "../../tracking/core";
import type { StudioEvent, studioEvents } from "../../tracking/events";

export const { I18nProvider, useI18n, languages, sourceMessage } = createI18n(messages);
export { useRouteDocumentTitle } from "@opendesignai/shell-sdk/react";
export type MotionEvents = { [E in StudioEvent]: EventFields<(typeof studioEvents)[E]> };
export const tracker = createTracker<MotionEvents>();
export const { track: trackMotion, send, flush: flushMotionTracking } = tracker;
```

and connects them in its mount entry:

```ts
import { connectShell } from "@opendesignai/shell-sdk";
import { ShellProvider } from "@opendesignai/shell-sdk/react";

export async function mount(el: HTMLElement, ctx: MountContext): Promise<MountHandle> {
  const sdk = await connectShell(ctx.bridge);
  const disconnect = tracker.connect(ctx);
  const root = createRoot(el);
  root.render(createElement(ShellProvider, { context: ctx, sdk }, createElement(App)));
  return {
    unmount() {
      root.unmount();
      disconnect();
    },
  };
}
```

`connectShell` gives the mount its SDK with the shell's capability list, and `ShellProvider`
hands it to the components below, which read it with `useShellSdk()` (`sdk.models`,
`sdk.available(…)`), right from the first render. Without `sdk` the provider asks the shell
itself and `useShellSdk()` is `null` until it answers
([Using capabilities](using-capabilities.md#from-react)). The adapters work either way.

| Symbol (shell module)                        | Sites | Replacement                                         | Same signature                                                                                              | Product-side line                                                                          |
| -------------------------------------------- | ----- | --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `useI18n` (`i18n/I18n.tsx`)                  | 141   | `createI18n(catalog).useI18n`                       | Yes                                                                                                         | `export const { I18nProvider, useI18n, languages, sourceMessage } = createI18n(messages);` |
| `I18nProvider` (`i18n/I18n.tsx`)             | 1     | `createI18n(catalog).I18nProvider`                  | Yes                                                                                                         | (same line)                                                                                |
| `languages` (`i18n/I18n.tsx`)                | 1     | `createI18n(catalog).languages`: the catalog's list | Yes                                                                                                         | (same line)                                                                                |
| `sourceMessage` (`i18n/messages.ts`)         | 2     | `createI18n(catalog).sourceMessage`: the catalog's  | Yes                                                                                                         | (same line)                                                                                |
| `useRouteDocumentTitle` (`i18n/I18n.tsx`)    | 1     | `useRouteDocumentTitle`, over `chrome@1` `setTitle` | Yes                                                                                                         | `export { useRouteDocumentTitle } from "@opendesignai/shell-sdk/react";`                   |
| `trackMotion` (`motion/tracking.ts`)         | 11    | `createTracker<Events>().track`, over `tracking@1`  | At every call site: the same parameters per event and the same receipts; not when passed as a value (below) | `export const { track: trackMotion, send, flush: flushMotionTracking } = tracker;`         |
| `send` (`motion/reporting.ts`)               | 8     | `tracker.send`                                      | At every call site, as `trackMotion`; not when passed as a value (below)                                    | (same line)                                                                                |
| `flushMotionTracking` (`motion/tracking.ts`) | 1     | `tracker.flush`, over `tracking@1` `flush`          | Yes, receipts included                                                                                      | (same line)                                                                                |

"Yes" is checked by a type test (`packages/shell-sdk/src/react/signatures.test.ts`) against the
original declarations, transcribed from the Motion snapshot S2 surveyed. For `trackMotion` and
`send` it checks both uses: called directly, and passed as a value. Every adapter also has
behaviour tests rendered in happy-dom.

What changes behind the same signatures:

- **`I18nProvider`, `useI18n`.** The locale comes from the shell: `ctx.locale` when mounted,
  then `i18n@1` `localeChanged`. A shell locale the product lacks maps to the product locale with
  the same language (`zh` → `zh-CN`), else to the catalog's `fallbackLocale`, or its first locale
  when it has none; `ctx.locale` and every `localeChanged` go through the same rule. `setLocale`
  asks the shell (`i18n@1` `setLocale`) and the view switches when the shell agrees; a locale the
  shell refuses leaves it as it is. The provider no longer reads or writes `localStorage`,
  `<html lang>`, the title or `<meta>` tags, and no longer syncs the desktop shell: the shell
  does all of that. `initialLocale` applies only without a `ShellProvider` (tests, standalone
  use); inside one it is ignored. Messages still load per locale through the catalog's
  `ensureLocaleLoaded`, keeping the current locale on screen until they arrive.
- **`languages`, `sourceMessage`.** The product's own, passed through: the catalog decides which
  locales the product has, and maps translated text back to source messages. The two
  `sourceMessage` sites may as well keep importing the product's messages module directly.
- **`useRouteDocumentTitle`.** The same stack: the latest title shows and the one below returns
  when its view unmounts. It sets the title through `chrome@1` `setTitle`; with no title left it
  sends `null` and the shell shows its default title, where the old hook used the product's
  page metadata.
- **`trackMotion`, `send`, `flushMotionTracking`.** Events go to `tracking@1`; the shell adds the
  product id, device id and identity, and applies consent and Do Not Track. Checking properties
  against the product's event registry stays in the product if it wants it. Receipts map from
  the shell's answer: accepted → `queued`, `accepted: false` → `disabled`, `INVALID_PARAMS` →
  `invalid`, `CONFLICT` → `duplicate`, `BUSY` or `QUOTA_EXCEEDED` → `full`, anything else or no
  connected shell → `config_unavailable`; for `flush`, success → `accepted`, `BUSY` or `TIMEOUT`
  → `retry`, `UNSUPPORTED` or no shell → `disabled`, other errors → `drop` (`empty` is never
  returned). Before `tracker.connect(ctx)` and after its disconnect, nothing is sent; nor while
  mounts on different bridges are connected at once ([below](#several-mounts-at-once)).

### Passing `trackMotion` and `send` as values

Called directly, `tracker.track` and `tracker.send` take the same parameters as the originals
for every event. Their generic function types differ, though: the adapter's `properties` is
`Events[E]`, the original's `EventFields<(typeof studioEvents)[E]>`, and TypeScript does not
relate the two while `E` is unresolved. So the adapter does not fit a parameter declared with the
old generic type, and a wrapper generic in the event cannot forward its `properties` to it. A
type check of the Motion snapshot S2 surveyed, with the adapters bound at the old paths, reports
errors at these places only:

- `studio/src/motion/MotionStudioHost.tsx:30` (one of the 166 sites) and
  `studio/src/motion/MotionAppShell.tsx:12` (shell code, which B2 moves into the shell) pass
  `trackMotion` to `installEditorTracking`. Its parameter type `Send`
  (`studio/src/motion/editorTracking.ts:6`) is the old generic type.
- `studio/src/webmcp/tracking.ts:12-15`: `report` is generic in the event and forwards its
  `properties` to `trackMotion`.
- `studio/src/motion/reporting.ts:15-20`: the old `send` does the same, but the binding module
  replaces it with `tracker.send`, so it needs no change.

Motion's change is three type annotations, nothing else. With `MotionEvents` from the binding
module above (the event map it passes to `createTracker`), three places type `properties` as
`MotionEvents[E]` instead of `EventFields<typeof studioEvents[E]>`: `Send`
(`editorTracking.ts:6`), the local `trackMotion` (`editorTracking.ts:14`) and `report`
(`webmcp/tracking.ts:12`). `webmcp/tracking.ts` does not import `StudioEvent` today; it needs
that type import only if it declares `MotionEvents` itself instead of importing it.
`MotionStudioHost.tsx` and `MotionAppShell.tsx` then type-check as they are.

### Several mounts at once

The binding module creates the tracker once, so a call to `trackMotion`, `send` or
`flushMotionTracking` does not say which mount it comes from. The tracker keeps one connection
per `tracker.connect(ctx)` and decides by the bridges connected when the call is made:

- **One bridge.** One mount, or several on the same bridge (an effect that connects twice under
  React StrictMode): calls go to that bridge. Disconnecting a mount never disconnects another,
  whatever the order: after an overlapping remount, the mount that is left keeps sending. The
  bridge is decided when the call runs, not by the mount whose code makes it: a call that runs
  after its mount unmounted goes to the mount connected then, or nowhere. In Motion that is a
  `trackMotion` inside `import('./tracking').then(({ trackMotion }) => …)`, or after any other
  late `then`, that runs after a remount: the event lands on the new mount's bridge.
- **Several bridges.** Mounts on different bridges at once: a remount whose new mount starts
  before the old one has unmounted (the shell creates a bridge per mount), or several instances
  of the product on one page. Sending to either bridge could be the wrong mount's, so the
  tracker sends nothing: `track` resolves to `config_unavailable`, `flush` to `disabled`, and
  `send` drops the event. It reports this once per overlap with `console.error`, and sends
  again as soon as the mounts of one bridge are left.

Neither case needs a change at the call sites. Events from the overlap of a remount are lost;
the overlap lasts until the old mount's `unmount()` has run. A product that runs several
mounts at once for longer, or whose events must never reach another mount's bridge, creates
the tracker in `mount()`, one per mount, and hands it to its code, for example through a React
context. That changes the call sites: they take the tracker of their mount
(`useTracker().track(…)` with the product's own `useTracker` hook) instead of importing
`trackMotion`.

## 2. URLs

With one mount point per product ([contract §1.2](contract.md#12-mount-entry)), every Motion
page moves under `/motion`. The table lists Motion's current URLs from the S2 route survey
(`studio/src/router/createAppRouter.tsx`, line numbers in brackets) and where each one goes. It
is the input for B3, which moves Motion's router under the `/motion` basename.

- **Redirects are the shell's job.** The shell answers every old URL with a redirect to the new
  one, keeping the query string and hash, so bookmarks, shared links and links in sent emails
  keep working. The table is data, `registry/redirects.json`, run by the shell's generic
  matcher ([the shell](shell.md#redirects)); its tests cover every row below. Motion does not
  keep the old paths.
- **Old links on `/`.** The shell opens its settings for `page=settings` bookmarks that name a
  shell section or omit the section. Other links to `/` with a query string or a hash go to
  `/motion/`, where Motion reads them under its base path (B3).
  [Old links on `/`](#old-links-on-) has the rule.
- **Owners are decided for the pilot.** Every page in the first table is Motion's: Explore,
  Assets, Models (model hub and model overview), Design, the Agent placeholder, Templates,
  Skills, Scenarios and Brand kit included. The MCP setup page is Motion's during the pilot; its
  final owner is decided together with C6. Settings and the 404 page are the shell's; the
  settings page's MCP section (`/settings/mcp`) only links to `/motion/mcp-setup` during the
  pilot. Game mounts at `/studios/game` when enabled. Motion keeps its previous studio bookmarks.
- **`/` is the shell's.** It leads to the registry's `home`, which is `/motion/explore` during
  the pilot, as `/` leads to `/explore` today; without `home`, or when `home` leads into a
  product that is not enabled, to the first enabled product that can load, else the first
  enabled product.
- **Platform pages are added, not moved.** A page shared across products later becomes a new
  shell route; Motion's paths in this table do not change.
- Parameters keep their names; `*` keeps the rest of the path.

| Route id       | Current URL (createAppRouter line)                                                                                                                   | New URL                                                                                                                                                            | Owner                                                |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------- |
| motion         | `/motion` (51)                                                                                                                                       | `/motion` (Motion's home; unchanged)                                                                                                                               | Motion                                               |
| editor         | `/editor` (85), `/editor/:projectId` (86)                                                                                                            | `/motion/editor`, `/motion/editor/:projectId`                                                                                                                      | Motion                                               |
| studio         | `/create/:scene` (50), `/cinema/:scene` (53), `/sound` (57), `/sound/:tab` (58), `/audio` (59), `/audio/:tab` (60), `/studios/:studioId/:scene` (63) | `/motion/create/:scene`, `/motion/cinema/:scene`, `/motion/sound`, `/motion/sound/:tab`, `/motion/audio`, `/motion/audio/:tab`, `/motion/studios/:studioId/:scene` | Motion                                               |
| cinema         | `/cinema` (52)                                                                                                                                       | `/motion/cinema`                                                                                                                                                   | Motion                                               |
| scenarios      | `/scenarios` (64)                                                                                                                                    | `/motion/scenarios`                                                                                                                                                | Motion                                               |
| scenario       | `/scenarios/:id` (65)                                                                                                                                | `/motion/scenarios/:id`                                                                                                                                            | Motion                                               |
| skills         | `/studios/:studioId` (62), `/skills` (69), `/skills/:id` (70)                                                                                        | `/motion/studios/:studioId`, `/motion/skills`, `/motion/skills/:id`                                                                                                | Motion                                               |
| brand-kit      | `/brand-kit` (78), `/brand-kit/:id` (79), `/settings/brand-kit` (81)                                                                                 | `/motion/brand-kit`, `/motion/brand-kit/:id`, `/motion/brand-kit`                                                                                                  | Motion                                               |
| templates      | `/templates` (84), an overlay                                                                                                                        | `/motion/templates`                                                                                                                                                | Motion                                               |
| explore        | `/explore` (48), `/explore/:community` (49)                                                                                                          | `/motion/explore`, `/motion/explore/:community`                                                                                                                    | Motion                                               |
| assets         | `/assets` (76), `/assets/:id` (77)                                                                                                                   | `/motion/assets`, `/motion/assets/:id`                                                                                                                             | Motion                                               |
| model-hub      | `/model-hub` (71), `/model-hub/:id` (72), `/models/hub/:id` (73)                                                                                     | `/motion/model-hub`, `/motion/model-hub/:id`, `/motion/models/hub/:id`                                                                                             | Motion                                               |
| model-overview | `/models/:id` (74), `/models/*` (75)                                                                                                                 | `/motion/models/:id`, `/motion/models/*`                                                                                                                           | Motion                                               |
| design         | `/design` (54), `/design/projects/:projectId` (55), `/design/:scene` (56)                                                                            | `/motion/design`, `/motion/design/projects/:projectId`, `/motion/design/:scene`                                                                                    | Motion                                               |
| agent          | `/agent` (67), `/super-agent` (68), a placeholder                                                                                                    | `/motion/agent`, `/motion/super-agent`                                                                                                                             | Motion                                               |
| mcp            | `/mcp-setup` (82), `/mcp-setup/:client` (83)                                                                                                         | `/motion/mcp-setup`, `/motion/mcp-setup/:client`                                                                                                                   | Motion during the pilot; final owner decided with C6 |

Shell URLs:

| Current URL                                 | New URL                                                                       | Owner |
| ------------------------------------------- | ----------------------------------------------------------------------------- | ----- |
| `/settings` (80), `/settings/:section` (81) | unchanged                                                                     | shell |
| `/404` (87), `*` (88)                       | unchanged                                                                     | shell |
| `/` (47, redirects to `/explore` today)     | `/`, redirecting to the registry's `home`, `/motion/explore` during the pilot | shell |

Game bookmarks keep their query strings and fragments in both configurations.
In this table a known page is `explore`, `editor`, `editor/:id`, `play` or `play/:slug`.
In the two fallback rows, `*` excludes the roots, aliases and known pages listed above them.

| Bookmark                                    | Game enabled             | Game disabled, Motion enabled     |
| ------------------------------------------- | ------------------------ | --------------------------------- |
| `/game`                                     | `/studios/game`          | `/motion/studios/game`            |
| `/studios/game`                             | `/studios/game`          | `/motion/studios/game`            |
| `/game/app`, `/studios/game/app`            | `/studios/game`          | `/motion/studios/game/app`        |
| Known page under `/game` or `/studios/game` | `/studios/game/<page>`   | `/motion/studios/game/<page>`     |
| Known page under either app alias           | `/studios/game/<page>`   | `/motion/studios/game/app/<page>` |
| `/game/*` (fallback)                        | `/motion/studios/game/*` | `/motion/studios/game/*`          |
| `/studios/game/*` (fallback)                | `/motion/studios/game/*` | `/motion/studios/game/*`          |
| `/motion/studios/game`                      | `/motion/studios/game`   | `/motion/studios/game`            |
| `/motion/studios/game/*`                    | `/motion/studios/game/*` | `/motion/studios/game/*`          |

With Game enabled, the shell maps the old `/game/app` link and a cached
`/studios/game/app` redirect to the single mount. The root, explore, editor
and play pages keep their query and fragment. Other historical suffixes,
including shorts, arcade/level, text-to-video and old IDs, still resolve to
Motion when available. Explicit Motion links always stay there. The gateway
varies on Accept for browser navigations and preserves Motion's machine reads.
A cached five-minute redirect to the new mount needs no reverse redirect.

The old `providers` and `local` settings sections open Models. The `general` section opens
Appearance, which now contains the language control. The shell recognizes both path and
root-query bookmarks for these sections. `/settings/brand-kit` opens Motion’s Brand Kit
with the original query and fragment. Other supported settings sections retain their shell URLs.

### Old links on `/`

Today Motion's index route reads old links on `/` itself (`LegacyQueryRedirect`,
`studio/src/router/LegacyQueryRedirect.tsx`): `/?page=<page>` bookmarks, links that open a
project, and the links of DSH embeds.

- **The rule.** Checkout returns and root URLs with `utm_*` or `od_entry_*` parameters go to
  `/motion/explore` when no legacy bookmark selects another destination. After handling these and
  shell settings bookmarks, the shell sends root URLs with a query or hash to `/motion/` and
  preserves both. The `query-or-hash` rule in
  `registry/redirects.json` is covered by `redirects.test.ts` and `redirects.spec.ts`.
  - `/?page=skills` → `/motion/?page=skills`
  - `/?project=p_1#project/p_1` → `/motion/?project=p_1#project/p_1`
  - `/#project/p_1` → `/motion/#project/p_1`
  - `/?session=s_1` → `/motion/?session=s_1`
  - `/?embed=1&hostChrome=1#project/p_1` → `/motion/?embed=1&hostChrome=1#project/p_1`
- **Ahead of `home`.** The shell falls back to `home` for a bare `/` or `/?`. When Motion is
  disabled, root URLs outside the settings bookmarks also go to `home`. When Game is enabled,
  known Motion bookmark indicators and existing checkout returns select Motion; other query strings and ordinary hashes
  follow the configured home intact. Indicators select a route, not account or project authorization.
- **B3 keeps the reading.** Under the basename Motion's router sees `/motion/?page=skills` as
  `/?page=skills`, exactly what `LegacyQueryRedirect` reads today, so it keeps working there
  and must stay: without it, old bookmarks, links in sent emails and DSH embeds would land on
  Motion's home. Its cases in `studio/src/router/appRouter.test.tsx` are to pass under the
  `/motion` basename. Only `/mcp-setup?host=…`, which the resolver never read, is the shell's:
  the path rules move it to `/motion/mcp-setup?host=…`.

### Legacy API

The gateway routes `/api/<product>/*` through the product registry. A registered product without
a service URL returns 404. For unregistered names, the gateway forwards to Motion only when
the first segment after `/api/` appears in
[`migration.json`](../registry/migration.json). The path and query reach Motion as
received. Unknown segments return `{"error":"product_disabled","product":"<segment>"}` with
status 404. Bare `/api` and `/api/` return the same error without a `product` field.

The gateway rejects registry entries named after legacy API segments. The contract also
reserves `assets` for shell files at `/assets/*`. Motion's `/api/assets/global` remains part
of the legacy API during the migration.

When the production Motion revision, the composed pin or the pilot revision changes, compare
their server routes, client requests and external callback URLs. Keep every first segment
still used on any of those revisions in the list. The `compose-motion` CI job checks quoted
and anchored regex path prefixes in the pinned API entry point, route sources and shared
TypeScript files. It checks literal and `${base}`-prefixed catalog paths under `/api`, skips
the registered `/api/motion` segment and excludes the CLI integration guide. Review new
dynamic route expressions and external callback configuration when updating the list.

Once Motion's deployed routes, clients and external callbacks all use `/api/motion/*`, remove
the legacy list, the forwarding rule, the temporary registry reservation and their tests.

## 3. B3 theme migration

The contract's theme rules ([contract §4](contract.md#theme-and-tokens)) change how Motion
scopes its styles: today Motion puts `data-motion-ui`, `data-motion-studio` and `data-theme`
on `<html>` and switches the theme itself. On the platform the shell owns `<html>`, the theme
and its switch. The counts below are from openmotion `69f15883f`, outside `node_modules`.

- **`:root[data-motion-ui]` moves to the mount root.** 280 places in 24 files: 275 in 22
  stylesheets (most in `packages/design-system/studio/` and `studio/src/motion/theme.css`),
  and 5 in two tests. Each becomes a selector on Motion's mount root with the same
  specificity, (0,3,0) for `:root[data-motion-ui] .x`: for example
  `.om-root[data-motion-ui] .x`, with `om-root` and `data-motion-ui` on that root.
- **`paper` becomes `light`.** `[data-theme="paper"]` appears 42 times in 19 files, 40 of them
  in 17 stylesheets, the other two in the token generator (`packages/design-system/generate.js`)
  and a test; `[data-theme='paper']` 6 more times in 2 stylesheets
  (`studio/src/motion/game/`). All become `[data-theme="light"]`, read from the mount root,
  where Motion copies the shell's `data-theme`. Rules that take dark to be the absence of
  `paper` (`:not([data-theme="paper"])`, Studio's adapter layer) read `[data-theme="dark"]`
  instead: the shell always writes one of the two.
- **The theme switch goes.** `studio/src/utils/studioTheme.ts` (preference, defaults,
  `meta[name=theme-color]`, writes to `<html>`) and `studio/src/components/ThemeToggle.tsx`
  either call `chrome@1` `openSettings({ section: "appearance" })` or are removed. The shell
  keeps the preference from then on; carrying over the choice Motion saved
  (`hf-studio-ui-preferences`) belongs to the user-preference migration, outside B2a.
- **Portals move into the mount root.** Motion puts popups on `document.body`: `FeedbackLayer`
  appends its container there, `ClipContextMenu` portals there, and Base UI's `*.Portal` does
  by default. 56 source files under `studio/` and `packages/` use `createPortal` (28) or a
  `*.Portal` (28). Each gets a container inside the mount root, for example a portal root
  that `mount()` creates in `el` and passes down by context.
