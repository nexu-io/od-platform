# Apps sidebar

The shell owns global chrome. Products keep editor tools, project drawers and content. Registries without `sidebar` keep the existing frame. Only listed products opt in. Standalone Game uses its own chrome.

```json
{
  "sidebar": {
    "frames": ["design", "motion"],
    "items": {
      "gameStudio": "/studios/game",
      "motionStudio": "/motion",
      "designStudio": "/design",
      "library": "/motion/assets"
    }
  }
}
```

Use canonical product paths without query strings, escapes or fragments. The shell filters targets against enabled product roots and selects the longest matching path. Other keys include `create`, `explore`, `image`, `video`, `audio`, `threeD`, `plugins` and `mcp`. Configure HTTPS destinations in registry `links` for `github`, `feedback`, `community`, `nano` and `wan` (locale suffix without hyphen, e.g. `communityzhCN`). The upgrade entry uses `links.pricing` and optional `shell.pricingBadge` campaign messages `sidebar.first`, `sidebar.second`, `sidebar.third` and `sidebar.cta`. Use `tasks: true` for a task section. The host controls history access.

The shell sets `data-od-site-sidebar="true"` on the root passed to `mount(el, ctx)` **before** calling the product. With the marker, omit duplicate global navigation and header slots. The shell waits for content, without waiting for slots. The marker is absent otherwise. No SDK change is required. Keep product links and leave guards on the existing bridge. The shell uses ShellLink and its normal session, preferences, pricing and account actions.

The brand returns to Explore when enabled. Explore, Image and Video add `entry=workspace` on desktop. The host resolver accepts a known media scene and a bounded model ID from the current URL. Audio accepts music, sfx, speech, voice-clone, voice-changer, dubbing and stems. Some tabs only show previews in Game. It discards unrelated parameters. The desktop Studios list contains Game, Motion and Design. The drawer replaces Design with `cinema`, `shorts`, `marketing` and `explainer`. Missing keys hide entries. Settings include Help and, when a model service is configured, Models. Ultra annual and unknown-cycle Ultra accounts hide the upgrade card. Monthly Ultra stays eligible.

## Local development

Build the platform with `pnpm build`, then [run the Design launcher](design-local.md) and open `/design`. The dev gateway uses the preset in `registry/local-sidebar.ts` for a Design or Motion manifest. Pass `sidebar: false` to `odDevShell` for the original header, or supply a custom preset. Other products and registries without a sidebar keep the original frame. No deployment flag changes.

The preset lists both frames. A loadable Design app opens at `/design?mode=design&scene=prototype`, Motion at `/motion?mode=motion`. With only a session service, the studio link opens Apps Agent with the same mode and scene hints. Check `/__od/dev/products.json` for actual UI sources. The Design launcher alone supplies only a Motion session. To check a mounted Motion UI, serve the built Motion package through `odDevShell` with its manifest and App entry, configure the local Motion service and open `/motion/explore`.

The preset enables `appsLinks` for the exact Apps pages in the registry. Other site destinations also leave for Apps through the shell leave guard. The resolver and exit guard share the exact scene list in `registry/sidebar-media.ts`. Only the public `nano-banana-3-lite` model from Game shared/signup-grant.ts can cross origins for text-to-image and image-edit. Drop all other model identifiers. The guard rejects unlisted or repeated parameters and fragments. No local credentials or project query are copied. Local sessions and Apps sessions are independent. Signed-in Tasks links to Apps Agent for history. The local shell never reads private cloud history. A custom registry without `appsLinks` exposes only enabled local products.

## Game integration and release

The reference is opengame `e21c494c`. The platform team maintains the private React 19 package. There is no registry publication step. Build from an agreed immutable platform SHA, run `pnpm --filter @opendesignai/sidebar build`, then `pnpm --filter @opendesignai/sidebar pack --pack-destination "$TMPDIR"`. Inspect the tarball with `tar -tf` for JS, declarations, JSON, CSS, SVGs and LICENSE. Record the SHA and `sha256sum` alongside the internal artifact. Give each changed build a distinct version or SHA-qualified artifact name. Game should verify the checksum, pin a reviewed tarball using a relative `file:` dependency, commit the lockfile and test a frozen install. Verify CSS asset URLs in the built browser app. Restore the previous pin and lockfile together for rollback. Keep the old rail selectable until acceptance.

**Hosted Game** checks `el.dataset.odSiteSidebar === "true"` at mount. Keep editor tools, project drawers, active-route reporting and leave guards. Omit the second global rail and header slots. With no marker, retain existing chrome.

**Standalone Game** replaces the global rail and collapsed controls in WorkspaceFrame together. Adapt the existing Link to accept `to`, `className`, `current`, `children` and `onNavigate`. Preserve modified clicks. Call onNavigate once with keyboard or pointer for normal clicks and let the existing controller handle guards, same-page Create reset and route state. The example uses Game-owned adapters.

```tsx
import { Sidebar } from "@opendesignai/sidebar";
import "@opendesignai/sidebar/sidebar.css";

<Sidebar
  Link={WorkspaceLink}
  home="/explore"
  locale={locale}
  current={activeItem}
  routeKey={currentPage.href}
  items={enabledPaths}
  directories={{
    desktop: ["gameStudio", "motionStudio", "designStudio"],
    drawer: ["gameStudio", "motionStudio", "cinema", "shorts", "marketing", "explainer"],
  }}
  resolve={(key, path, layout) => workspaceHref(key, path, layout, currentPage)}
  account={{ name, menu: AccountMenu, signIn }}
  preferences={sidebarPreferences}
  links={localizedPublicLinks}
  feedback={openFeedbackDialog}
  search={WorkspaceSearch}
  upgradeCard={<SidebarUpgradeCard {...offerProps} />}
  taskGroups={AgentTaskGroups}
  onSelect={({ key, layout, trigger, nav_layout }) =>
    reportNavigation({ key, layout, trigger, nav_layout })
  }
/>;
```

Use workspacePageRouting for `/agent?mode=motion`, `/agent?mode=design&scene=prototype` and the current scene, audio tab and model. WorkspaceSearch receives `close`. AgentTaskGroups receives `close` and `labels` and owns both pinned and recent headings. Keep AgentTasksContext for status, mutations, diskless filtering and account isolation. The entire upgrade card replaces the default offer. The feedback callback opens Game's own modal. The shell's optional HTTPS feedback link opens a dialog with a link to the configured form. Inject a public Chinese community destination with `communityzhCN` and Discord with `community`. Keep invitation credentials out of source and public registries. Emit one navigation event per activation and preserve Game's Library events in the adapter. The shell uses the existing ui_click schema with creative_nav and nav_layout=sidebar.

### Standalone layout

Place the Sidebar fragment and a sibling `main` directly inside `.workspace`. Pass the committed pathname, search and hash as `routeKey` on every navigation, including Back and Forward. The dialog closes and native focus returns to its opener. The host owns the grid because an inert rail retains its width for animation.

```css
.workspace {
  display: grid;
  height: 100dvh;
  overflow: hidden;
  grid-template-columns: 0 minmax(0, 1fr);
  grid-template-rows: auto minmax(0, 1fr);
}
.workspace:has(> .od-side:not([inert])) {
  grid-template-columns: 232px minmax(0, 1fr);
}
.workspace > .od-side {
  grid-area: 1 / 1 / 3 / 2;
}
.workspace > .od-side-bar {
  grid-area: 1 / 2;
}
.workspace > main {
  grid-area: 2 / 2;
  min-width: 0;
  overflow: auto;
}
@media (prefers-reduced-motion: no-preference) {
  .workspace {
    transition: grid-template-columns 260ms cubic-bezier(0.22, 1, 0.36, 1);
  }
}
```

At 1440px, verify a 1208px main area when open and 1440px when collapsed. At 767px and below the drawer overlays the full-width main area. Check programmatic navigation, browser history and Escape with keyboard focus on the opener.

| New preference  | Legacy same-origin key                  | Default   |
| --------------- | --------------------------------------- | --------- |
| sidebar.open    | openmotion.app-sidebar.open             | open      |
| sidebar.studios | openmotion.app-sidebar.studios-expanded | collapsed |

The Game preferences adapter reads the new value first, falls back to legacy 1/0 or true/false, then writes the new key on change. Leave legacy values intact for rollback. Storage is origin-specific. Set the light theme on the document via `data-theme="light"`.

| Acceptance case                                   | Verify                                                                                   |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Standalone and hosted                             | One global rail, project drawer intact, guarded exit, back/forward and one return target |
| Forwarding and Game switches                      | No unavailable routes, brand fallback, correct drawer and Agent parameters               |
| Guest, login, logout, account or workspace switch | No stale titles, no private guest request, search clears with identity                   |
| Diskless and non-cloud                            | External filtering, active polling, reconnection, pinned order and host task actions     |
| Monthly and annual Ultra, unknown cadence         | Offer eligibility and checkout return                                                    |
| 767px, 768px and desktop                          | Drawer, Escape, keyboard focus, persisted collapse, reduced motion and light/dark themes |
| All 11 locales                                    | Long labels, Hot/Top, community selection and translated actions                         |
