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
- Use `shell.upgradeOffer` for `upgrade.price` and `upgrade.cta` in the signed-in upgrade dialog.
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
