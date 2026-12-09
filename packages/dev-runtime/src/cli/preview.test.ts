import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { expect, it, vi } from "vitest";
import { previewCommand } from "./preview.ts";

it("passes only the selected signed CI artifact to the approved control origin", async () => {
  const root = await mkdtemp(join(tmpdir(), "preview-cli-"));
  try {
    const tokenPath = join(root, "token");
    const artifactPath = join(root, "artifact.json");
    const token = randomBytes(32).toString("hex");
    const artifact = {
      receipt: { payload: JSON.stringify({ run: 17 }), signature: "fixture" },
      files: { "index.html": "fixture" },
    };
    await writeFile(tokenPath, token);
    await writeFile(artifactPath, JSON.stringify(artifact));
    const endpoint = "https://od-pr-control.powerformer.net";
    const sha = "a".repeat(40);
    const selection = { repo: "owner/product", pr: 12, sha };
    const args = [
      "--endpoint",
      endpoint,
      "--repo",
      selection.repo,
      "--pr",
      String(selection.pr),
      "--sha",
      sha,
      "--token-file",
      tokenPath,
    ];
    const controller = vi.fn<typeof fetch>(async () => Response.json({ status: "active" }));
    await expect(
      previewCommand(["publish", ...args, "--run", "17", "--artifact", artifactPath], controller),
    ).resolves.toEqual({ status: "active" });
    const [url, request] = controller.mock.calls[0]!;
    expect(url).toBe(`${endpoint}/__od/preview/publish`);
    expect(request?.redirect).toBe("error");
    expect(JSON.parse(String(request?.body))).toEqual({ ...selection, ...artifact });
    await expect(
      previewCommand(["publish", ...args, "--run", "18", "--artifact", artifactPath], controller),
    ).rejects.toThrow("run mismatch");
    for (const action of ["status", "revoke"]) {
      await previewCommand([action, ...args], controller);
      expect(controller.mock.lastCall?.[0]).toBe(`${endpoint}/__od/preview/${action}`);
    }
    const broken = args.map((arg) => (arg === endpoint ? "https://other.example" : arg));
    await expect(previewCommand(["status", ...broken], controller)).rejects.toThrow(
      "approved HTTPS",
    );
    expect(controller).toHaveBeenCalledTimes(3);
    const serviceFiles = [
      "--access-client-id-file",
      tokenPath,
      "--access-client-secret-file",
      tokenPath,
    ];
    await expect(
      previewCommand(["status", ...args, ...serviceFiles.slice(0, 2)], controller),
    ).rejects.toThrow("both file paths");
    await expect(
      previewCommand(["status", ...broken, ...serviceFiles], controller),
    ).rejects.toThrow("approved HTTPS");
    const alternate = args.map((arg) =>
      arg === endpoint ? "https://od-pr-control.other.powerformer.net" : arg,
    );
    await expect(
      previewCommand(["status", ...alternate, ...serviceFiles], controller),
    ).rejects.toThrow("fixed Test control origin");
    await previewCommand(["status", ...args, ...serviceFiles], controller);
    const serviceRequest = controller.mock.lastCall?.[1];
    const serviceHeaders = new Headers(serviceRequest?.headers);
    expect(serviceHeaders.get("CF-Access-Client-Id")).toBe(token);
    expect(serviceHeaders.get("CF-Access-Client-Secret")).toBe(token);
    expect(serviceHeaders.get("Authorization")).toBe(`Bearer ${token}`);
    expect(serviceRequest?.redirect).toBe("error");
    expect(controller).toHaveBeenCalledTimes(4);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
