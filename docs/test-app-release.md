# Fixed Test App releases

## Interface design

A product supplies a browser-ready ESM build. The platform owns packing, signing,
archive verification and the pointer protocol. Game is the first product on this
path. Fixed Test opts in separately for each product.

| Boundary     | Contract                                                                                                                                                                                                                                                                                                      |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Registration | A reviewed build policy binds the App name to a repository, integration branch and dedicated Test publisher. A manual platform main build checks the requested product SHA against the branch tip. Only the platform job packs and signs the descriptor. Product code runs in a read-only job.                |
| Release      | Schema 1 `release.json` binds the product manifest, source SHA, entry, shared ranges, routes, styles and every relative file's SHA-256. Its `version` hashes the JSON body without that field. The CLI installs the attested artifact under a per-product store.                                              |
| Archive      | Under `app-releases/test/<app>/<version>/`, create `files/<relative-path>` conditionally, verify every read-back including collisions, then create and verify `release.json`. A partial upload never changes the pointer.                                                                                     |
| Pointer      | The separate pointer publisher uses schema 2 at `test#<app>`, sort key `current`. Each generation CAS appends an audit row in the same transaction. Validate stable, optional candidate and immutable emergency fallback against all serving hosts. Rollback advances the generation and retains old objects. |
| Registry     | Add an enabled product with a service URL and its name in `appDelivery`. Remove the Game fixture link, feature and synthetic upstream when enabling real Game. The gateway publishes no internal URLs. The default registry stays unchanged.                                                                  |
| Gateway      | A new document binds `@od/<app>` and its observed generation. Only declared files resolve at `/__od/releases/<app>/<version>/<relative-path>`. Old pages keep their URLs. A missing binding fails the affected App document closed. Motion keeps its existing delivery mode and URL space.                    |

The existing Test archive prefix and pointer reader select the remote store.
This change grants no cloud access. Enabling a service, changing network policy
and switching a deployed pointer each require separate Test rollout coordination.
