import { once } from "node:events";
import { createServer, request, type IncomingMessage, type ServerResponse } from "node:http";
import Ajv2020 from "ajv/dist/2020.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isRecord } from "../../registry/motion-delivery.ts";
import spec from "../fixtures/http-contract/openapi.v1.json" with { type: "json" };

const path = "/fixture/echo";
const operation = spec.paths[path].post;
const contentType = "application/json";
const ajv = new Ajv2020({ strict: true });
const schemaId = "urn:od:http-fixture";
ajv.addKeyword({ keyword: "components", schemaType: "object" });
ajv.addSchema({ components: spec.components }, schemaId);

function validator(reference: { $ref: string }) {
  if (!/^#\/components\/schemas\/[A-Za-z][A-Za-z0-9_]*$/.test(reference.$ref))
    throw new Error(`Invalid fixture schema reference ${reference.$ref}`);
  const validate = ajv.getSchema(`${schemaId}${reference.$ref}`);
  if (!validate) throw new Error(`Missing fixture schema ${reference.$ref}`);
  return validate;
}

const validateRequest = validator(operation.requestBody.content[contentType].schema);
const validateOk = validator(operation.responses["200"].content[contentType].schema);
const validateError = validator(operation.responses["400"].content[contentType].schema);

async function readBody(stream: IncomingMessage) {
  const parts: Buffer[] = [];
  for await (const part of stream) parts.push(Buffer.from(part));
  return Buffer.concat(parts).toString("utf8");
}

async function respond(req: IncomingMessage, res: ServerResponse) {
  const write = (status: number, body: unknown) =>
    res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  if (req.url !== "/fixture/echo") {
    write(404, { error: "not_found" });
    return;
  }
  if (req.method !== "POST") {
    res.setHeader("allow", "POST");
    write(405, { error: "method_not_allowed" });
    return;
  }
  let body: unknown;
  try {
    body = JSON.parse(await readBody(req)) as unknown;
  } catch {
    write(400, { error: "invalid_request" });
    return;
  }
  if (
    req.headers["content-type"]?.split(";")[0]?.trim().toLowerCase() !== "application/json" ||
    !isRecord(body) ||
    Object.keys(body).length !== 1 ||
    typeof body.value !== "string" ||
    [...body.value].length < 1 ||
    [...body.value].length > 128
  ) {
    write(400, { error: "invalid_request" });
    return;
  }
  write(200, { value: body.value });
}

const server = createServer((req, res) => {
  void respond(req, res).catch(() => res.writeHead(500).end());
});
let port = 0;
beforeAll(async () => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing fixture address");
  port = address.port;
});
afterAll(async () => {
  if (server.listening) await server[Symbol.asyncDispose]();
});

function send(body: string, method = "POST", target = path, mediaType = contentType) {
  return new Promise<{ status: number; contentType: string | undefined; body: unknown }>(
    (resolve, reject) => {
      const outgoing = request(
        {
          hostname: "127.0.0.1",
          port,
          path: target,
          method,
          headers: { "content-type": mediaType, "content-length": Buffer.byteLength(body) },
        },
        (res) => {
          readBody(res)
            .then(
              (text) =>
                resolve({
                  status: res.statusCode!,
                  contentType: res.headers["content-type"],
                  body: text,
                }),
              reject,
            )
            .catch(reject);
        },
      );
      outgoing.on("error", reject);
      outgoing.end(body);
    },
  );
}

async function contractResponse(body: string, status: 200 | 400) {
  const actual = await send(body);
  expect(actual.status).toBe(status);
  expect(actual.contentType).toBe(contentType);
  const decoded: unknown = JSON.parse(String(actual.body));
  expect((status === 200 ? validateOk : validateError)(decoded)).toBe(true);
  return decoded;
}

describe("versioned HTTP fixture wire contract", () => {
  it.each(["x", "hello", "x".repeat(128), "🟢".repeat(128)])(
    "echoes a valid request",
    async (value) => {
      const body = { value };
      expect(validateRequest(body)).toBe(true);
      expect(await contractResponse(JSON.stringify(body), 200)).toEqual(body);
    },
  );
  it.each([
    {},
    null,
    [],
    { value: 1 },
    { value: "" },
    { value: "x".repeat(129) },
    { value: "ok", extra: true },
  ])("rejects an invalid request %j", async (body) => {
    expect(validateRequest(body)).toBe(false);
    expect(await contractResponse(JSON.stringify(body), 400)).toEqual({ error: "invalid_request" });
  });
  it("rejects malformed JSON with the declared error shape", async () => {
    expect(await contractResponse("{", 400)).toEqual({ error: "invalid_request" });
  });
  it("checks the declared route and media type boundary", async () => {
    const body = JSON.stringify({ value: "x" });
    expect((await send(body, "PUT")).status).toBe(405);
    expect((await send(body, "POST", "/missing")).status).toBe(404);
    expect((await send(body, "POST", path, "text/plain")).status).toBe(400);
    const charset = await send(body, "POST", path, "application/json; charset=utf-8");
    expect(charset.status).toBe(200);
    expect(validateOk(JSON.parse(String(charset.body)) as unknown)).toBe(true);
  });
  it("validates the fixture's OpenAPI version and referenced component schemas", () => {
    expect(spec.openapi).toBe("3.1.0");
    expect(operation.requestBody.required).toBe(true);
    for (const component of Object.values(spec.components.schemas))
      expect(ajv.validateSchema(component)).toBe(true);
  });
  it("detects response shape drift independently of the fixture", () => {
    expect(validateOk({ value: 1 })).toBe(false);
    expect(validateError({ error: "unknown" })).toBe(false);
  });
});
