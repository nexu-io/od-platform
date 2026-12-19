import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { expect, test, vi } from "vitest";
import { buildLocalStudios } from "./local-studios.ts";

vi.mock("node:child_process", () => ({ spawn: vi.fn<typeof spawn>() }));

test("studio builds can locate Git without inheriting service or deployment settings", async () => {
  const launch = vi.mocked(spawn);
  launch.mockImplementationOnce(() => {
    throw new Error("Build unavailable");
  });
  const temp = resolve(tmpdir());
  vi.stubEnv("TMPDIR", relative(process.cwd(), temp) || ".");
  vi.stubEnv("PATH", "/custom/bin");
  vi.stubEnv("OPENDESIGN_API_URL", "https://example.invalid");
  vi.stubEnv("OD_COMPOSE", "other.json");
  try {
    await expect(buildLocalStudios(".", new AbortController().signal)).rejects.toThrow(
      "Build unavailable",
    );
    const [, args, options] = launch.mock.calls[0]!;
    const stage = args.at(-1)!;
    expect(isAbsolute(stage)).toBe(true);
    expect(options.env).toEqual({
      PATH: "/custom/bin",
      TMPDIR: temp,
      OD_COMPOSE: join(stage, "products.json"),
      OD_SYMBOLS_DIR: join(stage, "symbols"),
      VITE_OD_DEV_RUNTIME: "1",
    });
    expect(existsSync(stage)).toBe(false);
  } finally {
    vi.unstubAllEnvs();
  }
});
