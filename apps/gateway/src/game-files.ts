import { assetMimeType } from "./asset-headers.ts";
import { failure } from "./game-session-response.ts";

const uuid = "[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}";
const chatExport = new RegExp(`^/super-agent/chats/${uuid}/export$`, "u");
const asset = new RegExp(`^/assets/${uuid}/versions/${uuid}/file$`, "u");
const play = new RegExp(
  `^/games/[\\w~-]+/play/(?:~t/[\\w-]+(?:\\.[\\w-]+)?/)?(?:\\.publication/(${uuid})/)?(.+)$`,
  "u",
);
const brand = new Map([
  ["preview.mp4", "video/mp4"],
  ["poster.png", "image/png"],
  ["package.zip", "application/zip"],
]);

function validPlayFile(raw: string) {
  try {
    const path = decodeURIComponent(raw);
    if (path.length > 240 || /[\p{Cc}\\:?#]|%[\da-f]{2}/iu.test(path)) return false;
    const segments = path.split("/");
    return (
      segments.every(
        (part) => part && !part.startsWith(".") && part !== "~t" && part.trim() === part,
      ) && segments.map(encodeURIComponent).join("/") === raw
    );
  } catch (error) {
    if (!(error instanceof URIError)) throw error;
    return false;
  }
}

function fileType(path: string, workspace: boolean) {
  const name = path.toLowerCase();
  if (/\.[cm]?js$/u.test(name)) return "javascript";
  if (name.endsWith(".md") || (workspace && name.endsWith(".markdown"))) return "text/markdown";
  const source = !workspace && /\.(tsx?|jsx|ya?ml|xml|wgsl)$/u.exec(name);
  if (source) return "source/" + source[1];
  if (name.endsWith(".ogg")) return "audio/ogg";
  if (name.endsWith(".wav")) return "audio/wav";
  if (
    /\.(?:html?|css|json|txt|csv|svg|png|jpe?g|webp|avif|gif|ico|mp3|m4a|aac|mp4|webm|glb|gltf|bin)$/u.test(
      name,
    ) ||
    (workspace ? /\.(?:pdf|zip)$/u.test(name) : /\.(?:woff2?|ttf|otf|wasm)$/u.test(name))
  )
    return assetMimeType(name)?.split(";", 1)[0] ?? "application/octet-stream";
  if (workspace) return "attachment";
  if (/\.(?:glsl|vert|frag)$/u.test(name)) return "text/plain";
  return "application/octet-stream";
}

export function gameFile(
  path: string,
  method: string,
  query: URLSearchParams,
  dest: string | null,
) {
  if (method !== "GET" && method !== "HEAD") return;
  const cloud = "/cloud-api" + path;
  const motion = "/motion-api" + path;
  if (asset.test(path)) return { target: motion, type: "asset" };
  const match = play.exec(path);
  if (match) {
    const relative = match[2];
    if (!relative || !validPlayFile(relative)) return;
    const extension = /\.(webp|png|jpe?g|gif|avif)$/u.exec(path)?.[1];
    if (extension && /^[\w./-]+$/u.test(relative) && (method === "GET" || match[1]))
      return {
        target: cloud,
        type: "image/" + (extension === "jpg" ? "jpeg" : extension),
        guest: true,
      };
    if (dest === "empty" && (method === "GET" || match[1]))
      return { target: cloud, type: fileType(path, false) };
    return;
  }
  if (method !== "GET") return;
  if (chatExport.test(path) && !query.size) return { target: cloud, type: "chat-zip" };
  if (/^\/games\/[\w~-]+\/trailer\/(?:video|clips\/[\w-]+)$/u.test(path))
    return { target: cloud, type: "video/mp4" };
  if (/^\/games\/external-cover\/ext-[a-z0-9][a-z0-9-]{1,120}$/u.test(path))
    return { target: cloud, type: "cover", guest: true };
  if (
    path !== "/super-agent/uploads/tickets" &&
    /^\/super-agent\/uploads\/[\w~-]+$/u.test(path) &&
    (!query.size || (query.size === 1 && query.get("download") === "1"))
  )
    return { target: cloud, type: "attachment" };
  if (
    path === "/super-agent/file-content" &&
    query.get("raw") === "1" &&
    query.getAll("raw").length === 1
  )
    return { target: cloud, type: fileType(query.get("path") ?? "", true) };
  if (/^\/exports\/[\w~-]+\/(?:view|download)$/u.test(path))
    return { target: motion, type: "export" };
  const name = /^\/brand-kits\/[\w~-]+\/files\/([^/]+)$/u.exec(path)?.[1];
  const type = name && brand.get(name);
  if (type) return { target: motion, type };
}

function matches(type: string, media: string) {
  const image = /^image\/[\w.+-]+$/u.test(media);
  if (type === "cover") return /^image\/(?:webp|png|jpeg|gif|avif)$/u.test(media);
  if (type === "chat-zip") return media === "application/zip";
  const assetMedia = image || /^(?:(?:video|audio)\/[\w.+-]+|model\/gltf-binary)$/u.test(media);
  if (type === "asset") return assetMedia;
  if (type.startsWith("source/")) {
    if (media === "application/octet-stream" || /^text\/[\w.+-]+$/u.test(media)) return true;
    if (type === "source/xml") return media === "application/xml";
    if (type === "source/jsx") return media === "application/javascript";
    if (type === "source/ts" || type === "source/tsx")
      return media === "application/typescript" || media === "application/javascript";
    return (
      (type === "source/yaml" || type === "source/yml") && /^application\/(?:x-)?yaml$/u.test(media)
    );
  }
  if (type === "javascript") return /^(?:text|application)\/javascript$/u.test(media);
  if (type === "attachment")
    return (
      assetMedia ||
      /^model\/(?:gltf\+json|obj|mtl|stl)$/u.test(media) ||
      /^application\/(?:json|octet-stream|pdf|zip|xml|x-ndjson|javascript|msword|vnd\.[\w.+-]+)$/u.test(
        media,
      ) ||
      /^text\/(?:plain|markdown|csv|typescript|tsx|jsx|javascript|html|css|x-scss|yaml|x-python|x-shellscript)$/u.test(
        media,
      )
    );
  return type === media;
}

function storageRedirect(location: string, storage: string | undefined, bucket: string) {
  if (!storage || !location.startsWith(storage + "/") || /[\\\s,#]/u.test(location)) return false;
  const url = URL.parse(location);
  return (
    url &&
    url.protocol === "https:" &&
    url.origin === storage &&
    !url.username &&
    !url.password &&
    url.pathname.startsWith(bucket) &&
    url.pathname.length > bucket.length
  );
}

export function gameFileHeaders(input: Headers, forwarded: Headers) {
  for (const name of [
    "range",
    "if-range",
    "if-none-match",
    "if-modified-since",
    "if-unmodified-since",
  ]) {
    const value = input.get(name);
    if (value) forwarded.set(name, value);
  }
}

function validPartialRange(range: string | null, length: string | null) {
  const [, first, last, total] = /^bytes (\d+)-(\d+)\/(\d+|\*)$/u.exec(range ?? "") ?? [];
  if (!first || !last || !total) return false;
  const start = BigInt(first);
  const end = BigInt(last);
  if (start > end || (total !== "*" && end >= BigInt(total))) return false;
  return length === null || (/^\d+$/u.test(length) && BigInt(length) === end - start + 1n);
}

function pinnedEntry(request: Request, response: Response) {
  if (response.status !== 302 || request.method !== "GET") return;
  const url = new URL(request.url);
  if (!/^\/cloud-api\/games\/[\w~-]+\/play\/index\.html$/u.test(url.pathname)) return;
  const revisions = url.searchParams.getAll("revision");
  const revision = revisions[0];
  if (
    revisions.length !== 1 ||
    !revision ||
    !/^[\w.:@-]{1,128}$/u.test(revision) ||
    revision === "." ||
    revision === ".."
  )
    return;
  url.pathname = url.pathname.replace(
    /index\.html$/u,
    ".revision/" + encodeURIComponent(revision) + "/index.html",
  );
  url.searchParams.delete("revision");
  url.searchParams.delete("rev");
  if (response.headers.get("location") === url.pathname + url.search) return url;
}

export async function gameFileResponse(
  send: (request: Request) => Promise<Response>,
  request: Request,
  type: string,
  storage: string | undefined,
  bucket = "/",
) {
  const { method } = request;
  let response = await send(request);
  const pinned = pinnedEntry(request, response);
  if (pinned) {
    await response.body?.cancel();
    response = await send(new Request(pinned, request));
  }
  const { status, headers: source, body } = response;
  const headers = new Headers({
    "cache-control": "private, no-store",
    "x-content-type-options": "nosniff",
    "content-security-policy": "sandbox; default-src 'none'",
    "referrer-policy": "no-referrer",
  });
  const location = source.get("location");
  const media = source.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
  const range = source.get("content-range");
  for (const name of ["etag", "last-modified", "accept-ranges"]) {
    const value = source.get(name);
    if (value) headers.set(name, value);
  }
  if (location !== null) {
    await body?.cancel();
    if (type !== "export" || status !== 302 || !storageRedirect(location, storage, bucket))
      return failure(502);
    headers.set("location", location);
    return new Response(null, { status, headers });
  }
  if (
    type === "export" ||
    (type === "chat-zip" && status !== 200) ||
    (status >= 400 && status !== 416)
  ) {
    await body?.cancel();
    return failure(status >= 400 ? status : 502);
  }
  if (status === 304 || status === 416) {
    await body?.cancel();
    if (status === 304 && media && !matches(type, media)) return failure(502);
    if (status === 416 && range !== null) {
      if (!/^bytes \*\/\d+$/u.test(range)) return failure(502);
      headers.set("content-range", range);
    }
    return new Response(null, { status, headers });
  }
  if (
    (status !== 200 && status !== 206) ||
    (status === 206 && !validPartialRange(range, source.get("content-length"))) ||
    !media ||
    !matches(type, media)
  ) {
    await body?.cancel();
    return failure(502);
  }
  if (status === 206 && range) headers.set("content-range", range);
  headers.set(
    "content-type",
    media.startsWith("text/") ||
      media === "application/javascript" ||
      media === "application/xml" ||
      (type.startsWith("source/") && media !== "application/octet-stream")
      ? "text/plain; charset=utf-8"
      : media,
  );
  for (const name of ["content-length", "content-disposition", "content-encoding"]) {
    const value = source.get(name);
    if (value) headers.set(name, value);
  }
  if (method === "HEAD") await body?.cancel();
  return new Response(method === "HEAD" ? null : body, { status, headers });
}
