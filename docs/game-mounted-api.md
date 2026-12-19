# Mounted Game requests on fixed Test

The shell mounts Game at `/studios/game`. Prefix the paths below with `/api/game`.
Both upstream prefixes go to the fixed Game instance. The media prefix is a
compatibility path on that instance. It never selects the Motion service.

Except for guest calls, the gateway checks the two session owners and active
workspaces before forwarding. Guest calls require both sessions to be absent.
Readiness and public dictionaries ignore cookies. Writes require the shell origin. The upstream decides
whether the caller can operate on the specific project, chat or publication.

## Public dictionaries and region

GET and HEAD on `/games/locales/<sha256>.json` fetch a translation pack or check its
headers under `/cloud-api`. The filename requires 64 lowercase hexadecimal digits.
Do not attach sessions, assertions or query parameters. Keep the upstream
`public, max-age=31536000, immutable` policy on successful JSON files only.

The guest publish picker defaults to the global market. Set
`OD_GAME_MOUNT_CLOUDFLARE_CIDRS` only for a fixed Test ALB that appends its
direct peer to X-Forwarded-For and an edge that overwrites CF-IPCountry.
Supply the edge networks as comma-separated CIDRs. Only runtime-config receives
the two-letter code, after the gateway verifies both the ALB and the last hop.
Without that configuration the gateway omits the header. Client-supplied
country alternatives never select the market.

## Discovery and editing

These use `/cloud-api` except for readiness.

| Method | Path                                | Caller and purpose                                                                |
| ------ | ----------------------------------- | --------------------------------------------------------------------------------- |
| GET    | /healthz                            | Shell readiness check against /api/health/ready                                   |
| GET    | /games                              | Gallery loads the guest or owner catalog                                          |
| GET    | /games/external-feed                | Gallery loads external playable titles for guests and owners                      |
| GET    | /games/runtime-config               | Publish picker reads the market and isolated preview origin, including for guests |
| GET    | /games/market-trends                | Guest and owner discovery shows market data                                       |
| GET    | /games/trend-board                  | Guest and owner discovery ranks titles                                            |
| GET    | /games/community-feed               | Community page loads posts for guests and owners                                  |
| GET    | /games/search                       | Gallery searches public games or the owner's catalog                              |
| GET    | /games/interactions                 | Guest and owner cards load interaction totals                                     |
| PUT    | /games/community-feed/:id/like      | Community page updates a like                                                     |
| PUT    | /games/community-feed/:id/reactions | Community page toggles a reaction                                                 |
| PUT    | /games/community-follows            | Community page saves followed topics                                              |
| POST   | /games/random-trial                 | Trial picker selects public games for guests or owners from bounded JSON          |
| POST   | /games                              | Composer starts a project                                                         |
| GET    | /games/:id                          | Editor loads project metadata                                                     |
| DELETE | /games/:id                          | Project menu removes a project                                                    |
| GET    | /games/:id/card                     | Gallery opens a public card or owner project                                      |
| GET    | /games/:id/preview-url              | Player requests an isolated preview, restricted to templates for guests           |
| GET    | /games/:id/load-status              | Player polls readiness                                                            |
| POST   | /games/:id/load-reset               | Player retries loading                                                            |
| POST   | /games/:id/remix                    | Remix dialog creates a copy                                                       |
| GET    | /games/:id/remix-state              | Remix editor loads saved state                                                    |
| POST   | /games/:id/remix-state              | Remix editor saves a revision                                                     |
| POST   | /games/:id/play                     | Player records guest or owner play counts                                         |
| POST   | /games/:id/reaction                 | Player records an owner reaction                                                  |
| POST   | /games/:id/favorite                 | Player updates favorites                                                          |
| GET    | /games/:id/tuning                   | Tuning panel loads settings                                                       |
| PUT    | /games/:id/tuning/draft             | Tuning panel saves a draft                                                        |
| POST   | /games/:id/tuning/commit            | Tuning panel applies the draft                                                    |
| POST   | /games/:id/tuning/reset             | Tuning panel resets settings                                                      |
| GET    | /games/:id/mechanic                 | Editor checks available mechanics                                                 |
| POST   | /games/:id/mechanic-verify          | Editor runs a mechanics check                                                     |
| GET    | /games/:id/handoff                  | Editor reads handoff state                                                        |
| GET    | /games/:id/trailer                  | Trailer panel loads generation state                                              |
| POST   | /games/:id/trailer                  | Trailer panel requests generation                                                 |
| GET    | /games/:id/files                    | Artifact browser lists files for a revision                                       |
| POST   | /games/model-preview-ticket         | Model viewer requests the separate frame and signed download                      |

## Chat and generation

These use `/cloud-api`. Chat events are the only streaming response. The gateway
forwards Last-Event-ID and the backend sends the current snapshot on reconnect.
Game sends a ping comment every 15 seconds. The gateway deadline ends at response headers.

| Method | Path                                              | Caller and purpose                                  |
| ------ | ------------------------------------------------- | --------------------------------------------------- |
| GET    | /agent-runtimes                                   | Guest and owner agent picker lists runtimes         |
| GET    | /settings/agents                                  | Agent picker loads configured agents                |
| POST   | /agent-runtimes/bridge/:bridge/inspect/:id        | Agent picker inspects a connected runtime           |
| GET    | /super-agent/resources                            | Composer searches resources                         |
| GET    | /super-agent/preferences                          | Composer restores preferences                       |
| PATCH  | /super-agent/preferences                          | Composer saves preferences                          |
| GET    | /super-agent/chats                                | Sidebar lists conversations                         |
| POST   | /super-agent/chats                                | Composer creates a conversation                     |
| GET    | /super-agent/chats/:id                            | Chat panel restores the conversation                |
| PATCH  | /super-agent/chats/:id                            | Chat panel edits title, pins and artifact selection |
| DELETE | /super-agent/chats/:id                            | Sidebar removes a conversation                      |
| GET    | /super-agent/chats/:id/events                     | EventSource receives chat snapshots and patches     |
| POST   | /super-agent/chats/:id/turn                       | Composer starts generation                          |
| POST   | /super-agent/chats/:id/stop                       | Composer cancels generation                         |
| POST   | /super-agent/chats/:id/approve                    | Approval dialog submits the user's decision         |
| POST   | /super-agent/chats/:id/compact                    | Chat panel compacts history                         |
| POST   | /super-agent/chats/:id/model                      | Composer switches models                            |
| POST   | /super-agent/chats/:id/queue                      | Composer queues a turn                              |
| PATCH  | /super-agent/chats/:id/queue/:item                | Queue editor updates a turn                         |
| DELETE | /super-agent/chats/:id/queue/:item                | Queue editor removes a turn                         |
| POST   | /super-agent/chats/:id/queue/:item/send           | Queue editor sends a turn immediately               |
| POST   | /super-agent/chats/:id/annotations                | Chat preview attaches a JSON annotation             |
| POST   | /super-agent/preview-annotations/:session         | Preview panel saves a session annotation            |
| POST   | /super-agent/chats/:id/preview-snapshot           | Chat panel requests a preview snapshot              |
| POST   | /super-agent/external-tasks/game/:project/dismiss | Sidebar dismisses a Game task                       |
| POST   | /super-agent/feedback                             | Chat panel submits turn feedback                    |
| GET    | /super-agent/files                                | Attachment picker lists files                       |
| GET    | /super-agent/file-content                         | Artifact browser reads JSON without a raw selector  |
| GET    | /super-agent/uploads/:id?format=json              | Attachment preview reads JSON only                  |
| GET    | /model-catalog/search                             | Model picker searches the catalog                   |
| POST   | /model-catalog/open                               | Model picker opens a catalog artifact               |
| POST   | /model-catalog/acquire                            | Model picker acquires the selected model            |
| POST   | /model-catalog/import                             | Editor imports a prop into a game                   |

## Media and publishing

| Prefix      | Method | Path                                     | Caller and purpose                                                                                              |
| ----------- | ------ | ---------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| /motion-api | GET    | /models/status                           | Media picker checks provider availability                                                                       |
| /motion-api | GET    | /models/catalog                          | Media picker reads the model directory                                                                          |
| /motion-api | GET    | /models                                  | Media picker pages through fallback results                                                                     |
| /motion-api | GET    | /template-catalog                        | Composer searches templates                                                                                     |
| /motion-api | GET    | /brand-kits/catalog                      | Resource picker lists brand kits                                                                                |
| /motion-api | GET    | /brand-kits/:id                          | Artifact browser reads a saved kit or the deferred response                                                     |
| /motion-api | POST   | /phase1/call                             | Asset picker and generation panel call the GUI asset tool for list, get, generate, status, retry_save or cancel |
| /cloud-api  | GET    | /games/:id/compliance-audit              | Publish panel checks the selected revision                                                                      |
| /cloud-api  | GET    | /games/:id/export?report=1               | Package panel gets the JSON report and download reference                                                       |
| /motion-api | GET    | /web-publish/game/:id                    | Share panel reads publication status                                                                            |
| /motion-api | POST   | /web-publish/game/:id                    | Share panel publishes the selected revision                                                                     |
| /motion-api | DELETE | /web-publish/game/:id                    | Share panel withdraws the publication                                                                           |
| /cloud-api  | GET    | /publish/wechat/state/:id                | WeChat panel reads setup status                                                                                 |
| /cloud-api  | GET    | /web-publish/motion/:id                  | Historical chat share panel reads a Motion artifact's publication                                               |
| /cloud-api  | POST   | /web-publish/motion/:id                  | Historical chat share panel publishes a Motion revision                                                         |
| /cloud-api  | DELETE | /web-publish/motion/:id                  | Historical chat share panel withdraws a Motion link                                                             |
| /cloud-api  | GET    | /web-publish/design/:id                  | Historical chat share panel reads a Design artifact's publication                                               |
| /cloud-api  | POST   | /web-publish/design/:id                  | Historical chat share panel publishes a Design revision                                                         |
| /cloud-api  | DELETE | /web-publish/design/:id                  | Historical chat share panel withdraws a Design link                                                             |
| /cloud-api  | GET    | /publish/wechat/credentials              | WeChat setup lists saved application IDs                                                                        |
| /cloud-api  | PUT    | /publish/wechat/credentials              | WeChat setup saves the user's application key                                                                   |
| /cloud-api  | POST   | /publish/wechat/state/:id/appid          | WeChat setup selects an application                                                                             |
| /cloud-api  | POST   | /publish/wechat/state/:id/confirm        | Setup checklist records completion of a step                                                                    |
| /cloud-api  | POST   | /publish/wechat/state/:id/confirm-upload | Setup checklist records upload readiness                                                                        |
| /cloud-api  | POST   | /publish/wechat/state/:id/ip-check       | WeChat setup checks network access                                                                              |
| /cloud-api  | POST   | /publish/wechat/state/:id/preview        | WeChat panel requests a preview build                                                                           |
| /cloud-api  | POST   | /publish/wechat/state/:id/upload         | WeChat panel submits the selected build                                                                         |

These operations use the same owner and workspace checks as the editor. Only the
fixed Game service receives requests, including for historical chat artifacts.
Game applies its publication and credential checks. Keep request bodies out of logs.

For game packages, Game issues a single-object export URL and a separate proof valid for
60 seconds in the owner-only JSON report. The browser sends the proof in
`X-Game-Export-Proof` directly to storage. Keep both fields out of logs.
The report always has `Cache-Control: private, no-store`. Desktop launch and local file roots
stay outside this contract.

## Mounted file reads

Production, OGSD and fixed Test share the [file routes](../apps/gateway/src/game-files.ts).
Each mount keeps its session checks. Both prefixes target Game. Only external
covers and the existing raster play images allow guests. Game checks object access.

| Prefix      | Method    | Path                                                       | Expected response                                                                                      |
| ----------- | --------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| /motion-api | GET, HEAD | /assets/:uuid/versions/:uuid/file                          | Image, audio, video or binary glTF, including downloads                                                |
| /cloud-api  | GET       | /games/:id/trailer/video or /games/:id/trailer/clips/:clip | MP4                                                                                                    |
| /cloud-api  | GET       | /super-agent/uploads/:id                                   | Attachment, with no query or only `download=1`                                                         |
| /cloud-api  | GET       | /super-agent/file-content                                  | Workspace file with exactly one `raw=1`                                                                |
| /cloud-api  | GET       | /games/:id/play/:path                                      | Raster image or authenticated fetch with `Sec-Fetch-Dest: empty`. Pinned publications also accept HEAD |
| /cloud-api  | GET       | /games/external-cover/:id                                  | External feed ID, WebP, AVIF, PNG, JPEG or GIF only                                                    |
| /cloud-api  | GET       | /super-agent/chats/:uuid/export                            | Authenticated ZIP download, HTTP 200, no query                                                         |
| /motion-api | GET       | /brand-kits/:id/files/:name                                | `preview.mp4`, `poster.png` or `package.zip` with the corresponding type                               |
| /motion-api | GET       | /exports/:jobId/view or /exports/:jobId/download           | 302 to the configured Game storage origin only                                                         |

The gateway streams validated bytes with a sandbox, nosniff and private no-store
caching. Text, JavaScript and XML source is returned as plain text. Interactive
previews use the isolated origin. Range and conditional headers apply only to the
file request. Keep object names, query parameters and redirect targets out of logs.

The code tab and local package builders (CrazyGames, OpenPaaS, Douyin Mini Game
and manual TapTap packages) read play files with the original query, including
`r` and `revision`. For a GET of `play/index.html?revision=…`, Game can authorize
the entry and return a 302 to its revision-specific path. The gateway requests
that exact file once from the same Game service, with the same verified session.
A different project, revision, file, query or further redirect fails closed.
The browser receives the file bytes under the existing source restrictions.

For authenticated play reads, encode each filename segment with
`encodeURIComponent`. Unicode, punctuation and internal spaces are allowed.
The decoded relative path is limited to 240 UTF-16 code units. Hidden segments,
outer whitespace, control characters, encoded separators and double escapes
are rejected. The public raster route keeps its original ASCII filename set.
Shelf files can supply XML, JavaScript, TypeScript or YAML content types for
the corresponding source extensions. The browser receives those as plain text.

A chat download link uses the Game session cookie without SDK identity headers.
Game checks `projects:read` and chat access before returning the ZIP. The gateway
preserves the attachment name and length and rejects redirects. An unavailable
external cover keeps its upstream 404.
