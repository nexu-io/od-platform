import type { compareHttpShadow } from "./http-shadow.ts";
import fixture from "../fixtures/http-contract/openapi.v1.json" with { type: "json" };

const echo = "/fixture/echo";
const media = "application/json";
const original = fixture.paths[echo].post;
const message = fixture.components.schemas.Message;

const baseline = {
  ...fixture,
  paths: {
    [echo]: {
      post: {
        ...original,
        summary: "Echo a fixture message",
        parameters: [
          {
            name: "limit",
            in: "query",
            required: false,
            schema: { type: "integer", minimum: 1, maximum: 100 },
          },
        ],
        requestBody: {
          required: true,
          content: {
            [media]: {
              schema: {
                ...structuredClone(message),
                properties: {
                  ...structuredClone(message.properties),
                  locale: { type: "string", enum: ["en", "zh"] },
                },
              },
            },
          },
        },
        responses: {
          ...original.responses,
          "200": {
            description: "Echoed message",
            content: { [media]: { schema: structuredClone(message) } },
          },
        },
      },
    },
  },
};

type Spec = typeof baseline;
type Label = "compatible" | "incompatible";
type Control = { id: string; expected: Label; description: string; mutate: (spec: Spec) => void };
const operation = (spec: Spec) => spec.paths[echo].post;
const request = (spec: Spec) => operation(spec).requestBody.content[media].schema;
const reply = (spec: Spec) => operation(spec).responses["200"].content[media].schema;
const limit = (spec: Spec) => operation(spec).parameters[0]!;

function control(id: string, description: string, mutate: Control["mutate"]): Control {
  return { id, expected: id.startsWith("B") ? "incompatible" : "compatible", description, mutate };
}

const cases = [
  control("B01", "Remove existing echo path", (s) => {
    Reflect.deleteProperty(s.paths, echo);
  }),
  control("B02", "Require previously optional request locale", (s) => {
    request(s).required.push("locale");
  }),
  control("B03", "Require previously optional query parameter", (s) => {
    limit(s).required = true;
  }),
  control("B04", "Narrow allowed query maximum", (s) => {
    limit(s).schema.maximum = 10;
  }),
  control("B05", "Narrow allowed request string maximum", (s) => {
    request(s).properties.value.maxLength = 64;
  }),
  control("B06", "Raise minimum request string length", (s) => {
    request(s).properties.value.minLength = 2;
  }),
  control("B07", "Remove an accepted request locale", (s) => {
    request(s).properties.locale.enum = ["en"];
  }),
  control("B08", "Replace successful HTTP status", (s) => {
    const responses = operation(s).responses;
    Object.assign(responses, { "201": responses["200"] });
    Reflect.deleteProperty(responses, "200");
  }),
  control("B09", "Change response value type", (s) => {
    Object.assign(reply(s).properties, { value: { type: "integer" } });
  }),
  control("C01", "Add independent operation", (s) => {
    const copy = structuredClone(s.paths[echo]);
    copy.post.operationId = "echoExtra";
    Object.assign(s.paths, { "/fixture/extra": copy });
  }),
  control("C02", "Add optional query parameter", (s) => {
    operation(s).parameters.push({ ...limit(s), name: "extra" });
  }),
  control("C03", "Widen allowed query maximum", (s) => {
    limit(s).schema.maximum = 200;
  }),
  control("C04", "Widen allowed request string maximum", (s) => {
    request(s).properties.value.maxLength = 256;
  }),
  control("C05", "Lower minimum request string length", (s) => {
    request(s).properties.value.minLength = 0;
  }),
  control("C06", "Make required request value optional", (s) => {
    request(s).required = [];
  }),
  control("C07", "Add accepted request locale", (s) => {
    request(s).properties.locale.enum.push("fr");
  }),
  control("C08", "Add optional request field", (s) => {
    Object.assign(request(s).properties, { clientLabel: { type: "string" } });
  }),
  control("C09", "Revise operation summary only", (s) => {
    operation(s).summary += " with a label";
  }),
];

export function shadowControls() {
  return {
    base: structuredClone(baseline),
    cases: cases.map(({ mutate, ...details }) => {
      const spec = structuredClone(baseline);
      mutate(spec);
      return { ...details, spec };
    }),
  };
}

export function summarizeShadowControls(
  rows: { expected: Label; actual: ReturnType<typeof compareHttpShadow>["verdict"] }[],
) {
  const count = (expected: Label, actual: string) =>
    rows.filter((row) => row.expected === expected && row.actual === actual).length;
  return {
    compatibleControls: rows.filter((row) => row.expected === "compatible").length,
    breakingControls: rows.filter((row) => row.expected === "incompatible").length,
    falseBlocks: count("compatible", "incompatible"),
    falseAllows: count("incompatible", "compatible"),
    indeterminate: rows.filter((row) => row.actual === "indeterminate").length,
  };
}
