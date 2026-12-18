import { createHash, generateKeyPairSync, verify } from "node:crypto";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, expect, it, vi } from "vitest";
import { designIssuer } from "./design-assertion.ts";
import { readDesignIssuer } from "./env.ts";

const dir = mkdtempSync(join(tmpdir(), "design-issuer-"));
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const path = join(dir, "signing");
writeFileSync(path, privateKey.export({ format: "pem", type: "pkcs8" }), { mode: 0o600 });
const start = Math.floor(Date.now() / 1000) - 10;
const settings = { kid: "demo", path, start: String(start), end: String(start + 600) };
const fixed = designIssuer(settings, "fixed-test", "test");
const user = {
  authenticated: true,
  authMode: "oidc",
  authMethod: "session_cookie",
  user: { appUserId: "alice" },
  role: "admin",
  activeWorkspaceId: "one",
  workspaces: [{ id: "one", externalWorkspaceId: "team", role: "editor" }],
  scopes: ["projects:read", "projects:write"],
};
const session = { cookie: ["om_session=sample; other=ignored"] };
const browser = { ...session, origin: [fixed.origin] };
const data = {
  lookup: async () => user,
  method: "PUT",
  target: "/api/workspaces/team/archives/blobs/example?workspaceId=team",
  bytes: Buffer.from([0, 255, 64]),
  headersDistinct: {
    ...browser,
    "content-type": ["application/octet-stream"],
    "x-od-workspace-member-id": ["member"],
    "x-archive-upload-token": ["upload"],
    authorization: ["drop"],
  },
};
afterAll(() => rmSync(dir, { recursive: true, force: true }));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
const digest = (value: string | Buffer) => createHash("sha256").update(value).digest("base64url");
function decode(result: Headers | Response) {
  if (result instanceof Response) throw new Error(String(result.status));
  expect(result.has("authorization")).toBe(false);
  const [head = "", payload = "", signature = ""] = (
    result.get("x-od-design-assertion") ?? ""
  ).split(".");
  expect(
    verify(null, Buffer.from(head + "." + payload), publicKey, Buffer.from(signature, "base64url")),
  ).toBe(true);
  expect(JSON.parse(Buffer.from(head, "base64url").toString())).toEqual({
    alg: "EdDSA",
    typ: "od-design-test+jwt",
    kid: "demo",
  });
  return JSON.parse(Buffer.from(payload, "base64url").toString()) as Record<string, unknown>;
}
it("binds binary requests, session, membership and fresh nonces to the product", async () => {
  const lookup = vi.fn<() => Promise<typeof user>>(data.lookup);
  const claims = decode(await fixed.issue({ ...data, lookup }));
  expect(lookup).toHaveBeenCalledOnce();
  expect(lookup).toHaveBeenCalledWith("om_session=sample");
  const iss = "od-platform:fixed-test:design";
  expect(claims).toEqual({
    iss,
    aud: "open-design:fixed-test:cloud-api",
    sub: "alice",
    wid: "team",
    mid: "member",
    sid: digest(JSON.stringify([iss, "alice", "om_session=sample"])),
    role: "editor",
    scopes: user.scopes,
    method: "PUT",
    target: data.target,
    body: digest(data.bytes),
    headers: digest(
      JSON.stringify(["application/octet-stream", "", "member", "upload", "", "", "", "", ""]),
    ),
    origin: fixed.origin,
    iat: expect.any(Number),
    exp: Number(claims.iat) + 30,
    jti: expect.stringMatching(/^[0-9a-f-]{36}$/u),
  });
  expect(decode(await fixed.issue(data)).jti).not.toBe(claims.jti);
});
it.each(["local", "shared-test"])("isolates %s reads", async (site) => {
  const local = site === "local";
  const signer = designIssuer(
    settings,
    site,
    local ? "" : "test",
    local ? "http://localhost:8080" : undefined,
  );
  expect(
    decode(
      await signer.issue({
        ...data,
        headersDistinct: session,
        target: "/auth/session",
        method: "GET",
        bytes: Buffer.alloc(0),
      }),
    ),
  ).toMatchObject({
    iss: "od-platform:" + site + ":design",
    aud: "open-design:" + site + ":cloud-api",
    mid: "",
    origin: "",
  });
});
it.each([
  { headersDistinct: { origin: browser.origin } },
  { headersDistinct: { ...browser, cookie: ["om_session=x; om_session=y"] } },
  { headersDistinct: session },
  { target: data.target + "&workspaceId=team" },
  { target: data.target + "&workspaceMemberId=other" },
  { target: data.target.replace("team", "other") },
  { lookup: async () => ({ ...user, role: "viewer" }) },
  { lookup: async () => ({ ...user, workspaces: [...user.workspaces, ...user.workspaces] }) },
  { lookup: async () => ({ ...user, authMethod: "token" }) },
  { headersDistinct: { ...browser, "x-od-design-assertion": ["client"] } },
  { method: "HEAD" },
  { target: data.target + "&x=" + "a".repeat(4096) },
])("rejects invalid request %#", async (change) => {
  expect(await fixed.issue({ ...data, ...change })).toBeInstanceOf(Response);
});
it("checks the window again after the session lookup", async () => {
  expect(
    await fixed.issue({
      ...data,
      lookup: async () => {
        vi.spyOn(Date, "now").mockReturnValue((start + 571) * 1000);
        return user;
      },
    }),
  ).toMatchObject({ status: 401 });
});
it("requires an explicit isolated signing window and site", () => {
  expect(readDesignIssuer()).toBeUndefined();
  vi.stubEnv("OD_DESIGN_SIGNING_KID", settings.kid);
  expect(readDesignIssuer).toThrow(/Design signing/u);
  vi.stubEnv("OD_DESIGN_SIGNING_KEY_PATH", path);
  vi.stubEnv("OD_DESIGN_SIGNING_SITE", "fixed-test");
  vi.stubEnv("OD_DESIGN_SIGNING_START", settings.start);
  vi.stubEnv("OD_DESIGN_SIGNING_END", settings.end);
  vi.stubEnv("OD_DEPLOYMENT_ENV", "test");
  expect(readDesignIssuer()?.origin).toBe(fixed.origin);
  vi.stubEnv("OD_GAME_SIGNING_KEY_PATH", path);
  expect(readDesignIssuer).toThrow(/Design signing/u);
  expect(() => designIssuer(settings, "fixed-test", "prod")).toThrow(/Design signing/u);
  expect(() => designIssuer(settings, "local", "test", "http://localhost:8080")).toThrow(
    /Design signing/u,
  );
  expect(() => designIssuer(settings, "local", "", "http://remote.invalid:8080")).toThrow(
    /Design signing/u,
  );
});

it("rejects a local origin without signing settings", () => {
  vi.stubEnv("OD_DESIGN_LOCAL_ORIGIN", "http://127.0.0.1:9001");
  expect(readDesignIssuer).toThrow(/Design signing/u);
});
it("compares public key material across paths and independent files", () => {
  for (const product of ["GAME", "DESIGN"]) {
    for (const [name, value] of Object.entries({
      KEY_PATH: path,
      KID: product,
      START: settings.start,
      END: settings.end,
    }))
      vi.stubEnv("OD_" + product + "_SIGNING_" + name, value);
  }
  vi.stubEnv("OD_DEPLOYMENT_ENV", "test");
  vi.stubEnv("OD_DESIGN_SIGNING_SITE", "fixed-test");
  const alias = join(dir, "alias");
  symlinkSync(path, alias);
  const other = join(dir, "other");
  writeFileSync(other, privateKey.export({ format: "pem", type: "pkcs8" }), { mode: 0o600 });
  for (const keyPath of [alias, dir + "/./signing", other]) {
    vi.stubEnv("OD_GAME_SIGNING_KEY_PATH", keyPath);
    expect(readDesignIssuer).toThrow(/independent key/u);
  }
  writeFileSync(
    other,
    generateKeyPairSync("ed25519").privateKey.export({ format: "pem", type: "pkcs8" }),
  );
  expect(readDesignIssuer()?.origin).toBe(fixed.origin);
});
it.each(["//[", "http://[", "/auth//logout", "///auth/session"])(
  "rejects malformed target %s without a lookup",
  async (target) => {
    const lookup = vi.fn<typeof data.lookup>(data.lookup);
    expect(await fixed.issue({ ...data, target, lookup })).toMatchObject({ status: 400 });
    expect(lookup).not.toHaveBeenCalled();
  },
);
it.each([
  ["POST", "/auth/logout"],
  ["PUT", "/api/workspace/active"],
])("allows a viewer to confirm or revoke only with Origin: %s %s", async (method, target) => {
  const request = {
    ...data,
    method,
    target,
    bytes: Buffer.from("{}"),
    headersDistinct: browser,
    lookup: async () => ({ ...user, role: "viewer", scopes: ["projects:read"] }),
  };
  expect(decode(await fixed.issue(request))).toMatchObject({
    role: "viewer",
    scopes: ["projects:read"],
    method,
    target,
    origin: fixed.origin,
  });
  for (const headersDistinct of [session, { ...session, origin: ["https://other.invalid"] }])
    expect(await fixed.issue({ ...request, headersDistinct })).toMatchObject({ status: 403 });
  expect(await fixed.issue({ ...request, target: target + "/other" })).toMatchObject({
    status: 403,
  });
});
it("checks live permissions before requesting bytes and expiry after reading", async () => {
  const bytes = vi.fn<() => Promise<Buffer>>(async () => {
    vi.spyOn(Date, "now").mockReturnValue((start + 571) * 1000);
    return data.bytes;
  });
  expect(
    await fixed.issue({ ...data, bytes, lookup: async () => ({ ...user, role: "viewer" }) }),
  ).toMatchObject({ status: 403 });
  expect(bytes).not.toHaveBeenCalled();
  const lookup = vi
    .fn<() => Promise<unknown>>()
    .mockResolvedValueOnce(user)
    .mockResolvedValueOnce(new Response(null, { status: 503 }));
  expect(await fixed.issue({ ...data, bytes, lookup })).toMatchObject({ status: 401 });
  expect(bytes).toHaveBeenCalledOnce();
  expect(lookup).toHaveBeenCalledOnce();
});

it("rejects a signing window that closes during session revalidation", async () => {
  const clock = vi.spyOn(Date, "now").mockReturnValue((start + 570) * 1000);
  const lookup = vi
    .fn<typeof data.lookup>()
    .mockResolvedValueOnce(user)
    .mockImplementationOnce(async () => {
      clock.mockReturnValue((start + 571) * 1000);
      return user;
    });
  const result = await fixed.issue({ ...data, lookup, bytes: async () => data.bytes });
  expect(result).toMatchObject({ status: 401 });
  expect(lookup).toHaveBeenCalledTimes(2);
});

it.each([
  ["revoked session", { authenticated: false }, 401],
  ["changed subject", { ...user, user: { appUserId: "bob" } }, 403],
  [
    "changed workspace",
    {
      ...user,
      activeWorkspaceId: "two",
      workspaces: [{ id: "two", externalWorkspaceId: "other", role: "editor" }],
    },
    403,
  ],
  ["lost write role", { ...user, role: "viewer" }, 403],
  ["lost write scope", { ...user, scopes: ["projects:read"] }, 403],
  ["unavailable session", new Response(null, { status: 503 }), 503],
] as const)("rejects %s during a slow body read", async (_, changed, status) => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(start * 1000);
  const lookup = vi.fn<(cookie: string) => Promise<unknown>>(async (cookie) => {
    expect(cookie).toBe("om_session=sample");
    return Date.now() === start * 1000 ? user : changed;
  });
  const result = await fixed.issue({
    ...data,
    target: "/api/design/projects/p/snapshot",
    method: "POST",
    headersDistinct: browser,
    lookup,
    bytes: async () => {
      clock.mockReturnValue((start + 60) * 1000);
      return Buffer.from("{}");
    },
  });
  expect(result instanceof Response ? result.status : "signed").toBe(status);
  expect(lookup).toHaveBeenCalledTimes(2);
});

it("signs only the refreshed permissions when the session remains authorized", async () => {
  const lookup = vi
    .fn<typeof data.lookup>()
    .mockResolvedValueOnce(user)
    .mockResolvedValueOnce({
      ...user,
      role: "viewer",
      scopes: ["projects:read"],
    });
  expect(
    decode(
      await fixed.issue({
        ...data,
        method: "POST",
        target: "/auth/logout",
        headersDistinct: browser,
        lookup,
        bytes: async () => Buffer.alloc(0),
      }),
    ),
  ).toMatchObject({ role: "viewer", scopes: ["projects:read"] });
});

it.each([
  "content-type",
  "x-od-workspace-id",
  "x-od-workspace-member-id",
  "x-archive-upload-token",
  "x-od-console-intent",
  "range",
  "if-match",
  "if-none-match",
  "idempotency-key",
])("rejects duplicate %s fields before session lookup", async (name) => {
  const lookup = vi.fn<typeof data.lookup>(data.lookup);
  const result = await fixed.issue({
    ...data,
    headersDistinct: { ...browser, [name]: ["team", "two"] },
    lookup,
  });
  expect(result instanceof Response ? result.status : "signed").toBe(400);
  expect(lookup).not.toHaveBeenCalled();
});

it("preserves commas in a single signed field", async () => {
  const value = '"one", "two"';
  const result = await fixed.issue({
    ...data,
    headersDistinct: { ...browser, "if-match": [value] },
  });
  expect(decode(result).headers).toBe(
    digest(JSON.stringify(["", "", "", "", "", "", value, "", ""])),
  );
  expect(result instanceof Headers && result.get("if-match")).toBe(value);
});
