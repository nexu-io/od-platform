import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import matrix from "../fixtures/motion-continuity.json" with { type: "json" };
import {
  approvedOrigin,
  inspect,
  oldAsset,
  phases,
  sign,
  type Capture,
} from "./motion-continuity.ts";

const origin = "https://apps-test.powerformer.net";
const digest = "a".repeat(64);
const bytes = Buffer.from("old release bytes");
const hash = createHash("sha256").update(bytes).digest("hex");
const asset = oldAsset("/assets/old-123.js", hash);

function fixture() {
  const captures: Capture[] = phases.map((phase, i) => ({
    phase,
    origin,
    run: phase,
    matrixDigest: createHash("sha256").update(JSON.stringify(matrix)).digest("hex"),
    started: new Date(i * 2).toISOString(),
    ended: new Date(i * 2 + 1).toISOString(),
    asset,
    rows: matrix.samples.map(([id, , , kind]) => ({
      id: id!,
      result: kind === "receipt" ? "receipt-required" : "ok",
      ...(kind !== "receipt" && {
        status: kind === "not-found" ? 404 : ["protected", "mcp"].includes(kind!) ? 401 : 200,
        media:
          kind === "asset"
            ? "asset"
            : ["document", "legacy-game", "not-found"].includes(kind!)
              ? "html"
              : "json",
      }),
      ...(kind === "asset" && { hash }),
    })),
  }));
  const proof = {
    states: phases.map((run, i) => ({
      run,
      routeDigest: (i === 1 ? "b" : "a").repeat(64),
      gameTarget: i === 1 ? "candidate" : "original",
    })),
    rows: captures.flatMap(({ run, rows }) =>
      rows.map(({ id }) => ({
        id,
        run,
        owner: matrix.owner,
        target: "motion-api",
        digest,
        passed: true,
      })),
    ),
  };
  return { captures, proof };
}

describe("Motion continuity evidence", () => {
  it("refuses production, credentials in URLs, unsafe asset paths and malformed hashes", () => {
    for (const url of [
      "https://apps.open-design.ai",
      origin + "/some/path",
      "https://user@apps-test.powerformer.net",
    ]) {
      expect(() => approvedOrigin(url)).toThrow("Only the approved");
    }
    expect(() => oldAsset("/assets/../auth/me", hash)).toThrow("Supply a prior immutable");
    expect(() => oldAsset("/assets/old-123.js", "invalid")).toThrow("Supply a prior immutable");
  });

  it("does not count Access redirects, wrong redirect destinations or HTML masquerading as an asset", () => {
    expect(
      inspect("home", "document", "/", origin, {
        status: 302,
        type: "text/html",
        location: "https://example.test/cdn-cgi/access/login?opaque=1",
      }).result,
    ).toBe("access-blocked");
    const route = matrix.samples.find(([id]) => id === "game-id")![2]!;
    expect(
      inspect("game-id", "legacy-game", route, origin, {
        status: 301,
        type: "text/plain",
        location: "/studios" + route,
      }).result,
    ).toBe("ok");
    expect(
      inspect("game-id", "legacy-game", route, origin, {
        status: 301,
        type: "text/plain",
        location: "/studios/game/p1",
      }).result,
    ).toBe("http-mismatch");
    expect(
      inspect(
        "old-chunk",
        "asset",
        asset!.path,
        origin,
        { status: 200, type: "text/html", body: bytes },
        hash,
      ).result,
    ).toBe("http-mismatch");
    expect(
      inspect(
        "old-chunk",
        "asset",
        asset!.path,
        origin,
        { status: 200, type: "text/javascript", body: bytes },
        hash,
      ).result,
    ).toBe("ok");
    expect(
      inspect(
        "old-chunk",
        "asset",
        asset!.path,
        origin,
        { status: 200, type: "text/javascript", body: bytes },
        digest,
      ).result,
    ).toBe("http-mismatch");
  });

  it("preserves the expected shell 404 for the adjacent Games path", () => {
    const [id, , path, kind] = matrix.samples.find(([sample]) => sample === "game-neighbor")!;
    expect(inspect(id!, kind!, path!, origin, { status: 404, type: "text/html" }).result).toBe(
      "ok",
    );
    for (const response of [
      { status: 200, type: "text/html" },
      { status: 404, type: "application/json" },
    ]) {
      expect(inspect(id!, kind!, path!, origin, response).result).toBe("http-mismatch");
    }
    const { captures, proof } = fixture();
    for (const capture of captures) {
      capture.rows.find((row) => row.id === id)!.status = 200;
    }
    expect(sign(captures, proof).find((row) => row.id === id)?.result).toBe("hold");
  });

  it("requires actual three-state evidence in addition to all matching responses", () => {
    const { captures, proof } = fixture();
    expect(sign(captures, proof).every((row) => row.result === "pass")).toBe(true);
    expect(sign(captures, { states: [], rows: [] }).every((row) => row.result === "hold")).toBe(
      true,
    );
    proof.states[1]!.routeDigest = digest;
    expect(sign(captures, proof).every((row) => row.result === "hold")).toBe(true);
  });

  it("rejects 200 responses owned by the wrong service, missing QA receipts and changed asset bytes", () => {
    const { captures, proof } = fixture();
    proof.rows.find((row) => row.run === "precise" && row.id === "home")!.target = "wrong-service";
    proof.rows = proof.rows.filter((row) => row.id !== "qa-held-tab");
    captures[1]!.rows.find((row) => row.id === "old-chunk")!.hash = digest;
    captures[1]!.rows.find((row) => row.id === "billing-summary")!.media = "html";
    expect(
      sign(captures, proof)
        .filter((row) => row.result === "hold")
        .map((row) => row.id),
    ).toEqual(["home", "billing-summary", "old-chunk", "qa-held-tab"]);
  });
});
