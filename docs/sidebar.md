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

Use canonical product paths without query strings, escapes or fragments. The shell filters targets against enabled product roots and selects the longest matching path. Additional item keys are `create`, `explore`, `image`, `video`, `audio`, `threeD`, `plugins` and `mcp`. Configure HTTPS destinations in registry `links` for `github`, `feedback`, `community`, `nano` and `wan` (locale suffix without hyphen, e.g. `communityzhCN`). The upgrade entry uses `links.pricing` and optional `shell.pricingBadge` campaign messages `sidebar.first`, `sidebar.second`, `sidebar.third` and `sidebar.cta`. Use `tasks: true` for the guest empty state. Signed-in task history needs a host data source.

The shell sets `data-od-site-sidebar="true"` on the root passed to `mount(el, ctx)` **before** calling the product. With the marker, omit duplicate global navigation and header slots. The shell waits for content, without waiting for slots. The marker is absent otherwise. No SDK change is required. Keep product links and leave guards on the existing bridge. The shell uses ShellLink and its normal session, preferences, pricing and account actions.

## Combined site

Only Studio Motion opts in. The gateway derives entries from enabled mount and site forwarding switches. One product remains registered. Use only the exact destinations in `registry/studio-sidebar.ts`. ShellLink applies studioHref, motionExit and one returnTo. Studio Game keeps its existing frame. Product header slots are optional with the root marker.

The matched account loads conversation summaries and external Game tasks from the site via GET `/studio/_api/site/cloud-api/super-agent/chats`. Guest sessions never request private history. The endpoint uses the site cookie boundary and no-store responses. There is no write forwarding. The two HTML-only exceptions for Library and 3D are exact paths. No additional asset prefixes are forwarded.

## Reusing the view in Game

`packages/sidebar` builds the private workspace package `@opendesignai/sidebar`. Until a package release is agreed, build and pack it locally with `pnpm --filter @opendesignai/sidebar build` and `pnpm --filter @opendesignai/sidebar pack`. Import `Sidebar` and `@opendesignai/sidebar/sidebar.css`. The reference is opengame e21c494c, in particular AppSidebar and WorkspaceFrame.

Replace the global rail and collapsed controls together. Adapt Game's router to the supplied Link props (including current, className and onNavigate), inject the active key, enabled paths, locale and open preferences, and supply Game's account menu, upgrade action, workspace search and AgentTasksContext rows. The built-in search filters navigation. The host owns authentication, task mutations, pricing policy, feedback and URLs. Keep the existing product workspace and editor controls. Check both the 232px desktop rail and the drawer below 768px, guest and signed-in, before switching over.
