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
function validator(reference: { $ref: string }) {
  const name = /^#\/components\/schemas\/([A-Za-z][A-Za-z0-9_]*)$/.exec(reference.$ref)?.[1];
  if (!name) throw new Error(`Invalid fixture schema reference ${reference.$ref}`);
  const schema = spec.components.schemas[name as keyof typeof spec.components.schemas];
  if (!schema) throw new Error(`Missing fixture schema ${reference.$ref}`);
  return ajv.compile(schema);
}

const validateRequest = validator(operation.requestBody.content[contentType].schema);

async function readBody(stream: IncomingMessage) {
  const parts: Buffer[] = [];
  for await (const part of stream) parts.push(Buffer.from(part));
  return Buffer.concat(parts).toString("utf8");
}

async function respond(req: IncomingMessage, res: ServerResponse) {
  const write = (status: number, body: unknown) =>
    res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  if (req.method !== "POST" || req.url !== "/fixture/echo") {
    write(404, { error: "not_found" });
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
    req.headers["content-type"] !== "application/json" ||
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
  await server[Symbol.asyncDispose]();
});

function post(body: string) {
  return new Promise<{ status: number; contentType: string | undefined; body: unknown }>(
    (resolve, reject) => {
      const outgoing = request(
        {
          hostname: "127.0.0.1",
          port,
          path,
          method: "POST",
          headers: { "content-type": contentType, "content-length": Buffer.byteLength(body) },
        },
        (res) => {
          readBody(res)
            .then(
              (text) =>
                resolve({
                  status: res.statusCode!,
                  contentType: res.headers["content-type"],
                  body: JSON.parse(text) as unknown,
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
  const actual = await post(body);
  expect(actual.status).toBe(status);
  expect(actual.contentType).toBe(contentType);
  const schema = operation.responses[String(status) as "200" | "400"].content[contentType].schema;
  expect(validator(schema)(actual.body)).toBe(true);
  return actual.body;
}

describe("versioned HTTP fixture wire contract", () => {
  it.each(["hello", "x".repeat(128), "🟢".repeat(128)])("echoes a valid request", async (value) => {
    const body = { value };
    expect(validateRequest(body)).toBe(true);
    expect(await contractResponse(JSON.stringify(body), 200)).toEqual(body);
  });
  it.each([
    {},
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
  it("detects response shape drift independently of the fixture", () => {
    expect(validator(operation.responses["200"].content[contentType].schema)({ value: 1 })).toBe(
      false,
    );
    expect(
      validator(operation.responses["400"].content[contentType].schema)({ error: "unknown" }),
    ).toBe(false);
  });
});
