# Campaigns

The shell fetches the same-origin `GET /__od/campaigns` after startup. It checks the document
and calibrates its clock from the gateway's HTTP `Date` header and any cache `Age`.

| Surface                                             | Category      | HTTP interface                                                                      |
| --------------------------------------------------- | ------------- | ----------------------------------------------------------------------------------- |
| Campaign configuration                              | Business data | `GET /__od/campaigns`                                                               |
| `campaigns@1.list`                                  | UI            | The bridge selects placements for the product and browser context.                  |
| `campaigns@1.changed`                               | UI            | The bridge signals configuration, time window, locale, route, and audience changes. |
| Banner, launch dialog, countdown, and Pricing badge | UI            | The shell renders placements from the configuration document.                       |

## Publish a file

Edit [registry/campaigns.json](../registry/campaigns.json) in a pull request. Keep the campaign
`id` and `attribution.utmCampaign` stable for the same campaign. Increment `revision` with each
edit. Change `window.endsAt` to extend a campaign and `copy.messages` to update its wording.

`pnpm campaigns:check` validates the repository file in CI. To validate another file before
publishing, run `pnpm campaigns:check /absolute/path/to/campaigns.json`. The gateway and shell use
the same versioned schema.

The local and self-hosted gateway reads the repository file by default. Set `OD_CAMPAIGNS_PATH`
to serve a different file. The gateway re-reads its file on request after a 60-second TTL, serves
a weak ETag and a 60-second cache lifetime, and keeps serving its last valid configuration when
a read or validation fails. Use an atomic file replacement when updating a live gateway. The
shell polls while visible and keeps the last document it validated.

## Configuration

```json
{
  "schemaVersion": 1,
  "campaigns": [
    {
      "id": "winter_offer",
      "revision": 1,
      "window": { "startsAt": "2027-01-04T09:00:00Z", "endsAt": "2027-01-11T09:00:00Z" },
      "audience": {
        "products": ["motion"],
        "modes": ["web"],
        "paths": ["/motion/"],
        "signedIn": "any"
      },
      "attribution": {
        "utmCampaign": "winter_offer",
        "entrySource": "openmotion_manage_subscription"
      },
      "countdown": {
        "mode": "rolling",
        "cycle": "PT12H",
        "anchor": "2027-01-04T09:00:00Z",
        "capAtEnd": true
      },
      "copy": {
        "default": "en",
        "messages": {
          "en": {
            "banner.title": "**Winter offer**",
            "banner.cta": "View plans",
            "countdown.template": "Ends in {hours}:{minutes}",
            "pricing.badge": "Winter offer"
          }
        }
      },
      "placements": {
        "shell.banner": {
          "priority": 10,
          "dismiss": "local-day",
          "cta": { "kind": "pricing", "medium": "banner" }
        },
        "shell.pricingBadge": { "text": "pricing.badge" }
      }
    }
  ]
}
```

- Use ISO 8601 timestamps with a timezone. The start is inclusive and the end is exclusive.
  Add `startsAt` or `endsAt` to a placement to narrow its window. The highest-priority eligible
  campaign wins a placement. Equal priorities follow file order.
- Use `until-end` or `rolling` for the countdown. Rolling durations use fixed units from seconds
  through weeks. The shell refreshes seconds when the copy uses `{seconds}`, and minutes otherwise.
- Use plain text, `**bold**`, and `{days}`, `{hours}`, `{minutes}`, or `{seconds}`. Copy falls
  back from an exact locale to the same language, preferring the same script, then to `copy.default`.
- Use `shell.banner`, `shell.modal`, and `shell.pricingBadge` for shell placements. A modal can use
  `modal.title`, `modal.description`, `modal.cta`, and HTTPS images or video from the approved
  origins. Its `seen` settings can set a shared cookie name, domain, and URL handoff parameter.
  The browser session cookie and shell session storage suppress repeat displays.
- Use `pricing`, `console`, or `checkout` with a `medium` for billing CTAs. The shell resolves
  billing URLs from the product registry. A `path` CTA also takes an in-app `to` path.
- Use `?od_campaign_preview=<id>` during shell development to preview the configured shell surfaces
  outside their time windows. Production builds ignore the parameter.

## Read placements from a product

Give product placements names such as `motion:explore.hero`. Each mounted product can query its
own placements and subscribe to changes through the optional SDK client.

```ts
const campaigns = (await connectShell(ctx.bridge)).campaigns;
if (campaigns) {
  const refresh = () => campaigns.list({ placement: "motion:explore.hero" });
  const initial = await refresh();
  const unsubscribe = campaigns.on("changed", () => void refresh());
  // Use initial.data on success and call unsubscribe when the product unmounts.
}
```

## Motion Black Friday 2026

The campaign registry owns the hosted window, placement selection, and checkout attribution.
The last active instant precedes December 12 at 00:00 in Beijing (December 11 at 16:00 UTC).
The 12-hour countdown uses the campaign start as its anchor and stops at that deadline.
Motion uses its existing Studio components for the following placements.

| Placement               | Behavior                                                                                                              |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `motion:banner`         | Studio announcement. Explore hides it while the hero takes over. Closing it suppresses it for the local calendar day. |
| `motion:explore.hero`   | Explore hero and spotlight on the unfiltered Explore page. The template collection remains available separately.      |
| `motion:launchModal`    | Studio launch popup, with its existing seen cookie and session storage. The CTA opens the configured billing console. |
| `motion:modelHub.promo` | Offer pill on eligible Model Hubs.                                                                                    |
| `motion:studio.upgrade` | Campaign copy and checkout attribution for the Free/Go media generation gate.                                         |
| `shell.accountOffer`    | Account sign-in offer and annual-plan offer for signed-in Free/Go accounts.                                           |
| `shell.upgradeOffer`    | Annual promo price and call to action in the upgrade dialog.                                                          |
| `shell.pricingBadge`    | Studio header Pricing badge. The link retains the normal account-bound handoff.                                       |

For product placements with a pricing or console CTA, `campaigns@1.list` includes an optional
`href` resolved from the environment's registry links. The link provides a native destination
for browser link actions. The shell localizes the default Pricing path and preserves configured
custom paths, query parameters and fragments. Primary CTA clicks use `billing@1.openCheckout` with the campaign and
placement so the shell resolves the destination, account handoff, and UTM fields together.
The Motion launch modal opens the configured console directly, following standalone Motion and
preserving `od_bf_source_origin`, `od_bf_source_path`, and `od_bf_placement` at the destination.
For native browser link opens, the optional `campaigns@1.rememberCheckout` method accepts
`{ hookId, entryId, campaignId, placement }` and records an active product placement for checkout
return. It leaves the browser in control of the native navigation.

A deployed environment needs the campaign document and both `links.pricing` and
`links.billingConsole`. If the gateway mounts `OD_CAMPAIGNS_PATH`, the mounted document needs
the Black Friday placements as well. The Pricing site and billing service own eligible plans,
first-year amounts, subscriptions, and coupons.
