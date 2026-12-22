# One company sign-in for fixed Test previews (OPEND-6793)

**On hold.** This proposal changes no settings. Wait for site consolidation
to stabilize and obtain separate approval for the Cloudflare change and Test
validation. Scope is limited to these two fixed Test hosts.

| Host                                | Users and current behavior                                                                                                        |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `apps-test.powerformer.net`         | Staff and QA complete company Access sign-in before using the editor and its product login.                                       |
| `apps-test-preview.powerformer.net` | Motion's composition iframe and offscreen browser exporter, plus Game play and child assets, reach a separate Access application. |

On December 17 the team kept both Access applications. QA could first open
the preview host in a separate tab, complete Access and return to the editor.
A 404 at the preview root after authentication was expected. That workaround
restored playback and MP4 export, but a fresh browser still needs the extra
visit. In the incident, even with a signed Motion preview URL, the iframe
followed a 302 to Access and the authorization callback returned 400 with
`X-Frame-Options: SAMEORIGIN`. The canvas stayed black and export stalled at 2%.

The proposal removes the second interactive Access challenge. Keep both
origins separate and require company Access on both. Keep product login,
Motion's short-lived project-scoped `pt` checks and preview path restrictions.
Game shares the Access change, including session renewal. Its
[play routes](test-app-release.md#game-oidc-on-fixed-test) under
`/cloud-api/games/*/play` retain their own authorization, revision and asset
handling. Do not apply Motion's token format to Game.

## Cloudflare change after approval

1. In Zero Trust, open Access applications for the two exact hosts. Record
   the current destinations, policy order, identity providers, session and
   cookie settings and application audience dependencies in the restricted
   change record. Compare effective access for staff, QA and automation.
   Stop if joining would broaden access, if other destinations would be
   affected, or if an origin or service requires the old preview audience.
2. Arrange a separately approved temporary deny rule covering all requests
   to the exact preview host during the transfer. Verify it blocks access
   before detaching the old destination. Keep the editor protected throughout.
   If continuous protection or restoration cannot be guaranteed, stop.
3. Transfer the exact preview hostname, all paths, from the preview application
   to the editor's self-hosted application as a second public hostname.
   Preserve the original editor hostname and company policies. Keep the old
   configuration recoverable. Do not use a wildcard, Bypass policy, shared
   parent-domain cookie, DNS change or origin routing change.
4. Enable [Eager redirect cookie](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/#multi-domain-applications)
   and save. The first top-level sign-in should set separate cookies for
   both hosts through redirects before the iframe starts. Verify effective
   coverage and policy for both hosts after propagation, then lift the
   temporary deny and immediately check anonymous access. Existing sessions
   may need a fresh top-level sign-in.

## Acceptance in private browsing

- With a clean profile, open the preview host directly. Confirm Access
  challenges anonymous requests to the root, Motion preview and Game play.
  A disallowed identity must receive no project content.
- In a second clean profile start only at the editor. Complete company sign-in
  once and sign in to the product. Without manually opening the preview host,
  verify both host cookies are present. Check the official sample and a new
  Motion project. Play and scrub both, confirm no iframe Access login or
  callback 400, then run browser export past 2% and play the resulting MP4.
- With Access satisfied, verify a missing, expired, altered or wrong-project
  `pt` cannot return Motion content. Check that unrelated paths stay denied.
  Open a Game project and play a saved revision. Check child assets load,
  the revision is preserved and unauthorized projects remain inaccessible.
- Repeat after session expiry and a fresh sign-in. Record status codes,
  redirect hosts and outcomes only. Omit cookies, tokens and query strings.

## Rollback

On exposure, unexpected denial, repeated login, broken preview or Game
regression, reapply and verify the preview deny immediately. Restore the two
original destination sets, policies, cookie settings and audience bindings
from the change record. Confirm both applications protect their original
hosts before lifting the deny. If restoration fails, keep the deny and
escalate. Recheck anonymous denial, then repeat the separate-tab workaround
and verify Motion preview, export and Game play. Reverting this document
alone has no effect on Cloudflare.
