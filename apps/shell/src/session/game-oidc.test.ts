// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import { createGameSession, gameLoginUrl } from "./game-oidc.ts";
import { setup, stubService } from "./session.fixture.ts";
import { silentSignIn } from "./silent.ts";
import { parsePublicRegistry } from "../registry.ts";

vi.mock("./silent.ts", () => ({ silentSignIn: vi.fn<typeof silentSignIn>(async () => {}) }));

async function fixture(status: number) {
  const service = stubService();
  const { session } = setup();
  const account = await session.getAccount();
  const clear = vi.fn<() => void>();
  const gate = createGameSession(session, clear);
  const calls: string[] = [];
  const original = service.request.getMockImplementation()!;
  vi.mocked(silentSignIn).mockClear();
  service.request.mockImplementation(async (input, init) => {
    const path = String(input);
    if (!path.startsWith("/auth/game/")) return original(input, init);
    calls.push(path);
    if (path.endsWith("/logout")) {
      if (init?.method !== "POST") return new Response(null, { status: 405 });
      return Response.json({ ok: true });
    }
    return Response.json({}, { status });
  });
  return {
    gate,
    session,
    clear,
    account,
    calls,
    setStatus(next: number) {
      status = next;
    },
  };
}

it("requires an explicit boolean in the published registry", () => {
  for (const value of [false, "true", undefined]) {
    expect(
      parsePublicRegistry({ products: [], gameTestOidc: value })?.gameTestOidc,
    ).toBeUndefined();
  }
  expect(parsePublicRegistry({ products: [], gameTestOidc: true })?.gameTestOidc).toBe(true);
});

it("tries silent Game login once across remounts and falls back to an explicit link", async () => {
  const { gate, calls } = await fixture(401);
  const stop = gate.subscribe(vi.fn<() => void>());
  await vi.waitFor(() => expect(gate.snapshot()).toBe("login"));
  expect(calls).toEqual(["/auth/game/me", "/auth/game/me"]);
  stop();
  const again = gate.subscribe(vi.fn<() => void>());
  await vi.waitFor(() => expect(gate.snapshot()).toBe("login"));
  expect(silentSignIn).toHaveBeenCalledTimes(1);
  expect(silentSignIn).toHaveBeenCalledWith(
    "/auth/game/login?returnTo=%2Fauth%2Fgame%2Fsilent-complete&prompt=none",
    expect.any(AbortSignal),
  );
  expect(gameLoginUrl("/studios/game/editor/g1")).toBe(
    "/auth/game/login?returnTo=%2Fstudios%2Fgame%2Feditor%2Fg1&prompt=login",
  );
  again();
});

it("withholds the mount until both identities match after silent sign-in", async () => {
  const { gate, setStatus } = await fixture(401);
  vi.mocked(silentSignIn).mockImplementationOnce(async () => {
    setStatus(200);
  });
  const stop = gate.subscribe(vi.fn<() => void>());
  expect(gate.snapshot()).toBe("checking");
  await vi.waitFor(() => expect(gate.snapshot()).toBe("ready"));
  stop();
});

it("invalidates project state, revokes Game and checks again after scope changes", async () => {
  const { gate, calls, session, clear, account } = await fixture(200);
  const stop = gate.subscribe(vi.fn<() => void>());
  await vi.waitFor(() => expect(gate.snapshot()).toBe("ready"));
  const discard = vi.spyOn(session.intents, "clear");
  session.intents.save({ action: "open", returnTo: "/studios/game/editor/g1" });
  gate.changed({ ...account, workspace: { id: "new", name: "Other", role: "editor" } });
  expect(gate.snapshot()).toBe("checking");
  await vi.waitFor(() => expect(gate.snapshot()).toBe("ready"));
  expect(discard).toHaveBeenCalled();
  gate.changed({ ...account, user: { id: "other" } });
  await vi.waitFor(() => expect(gate.snapshot()).toBe("ready"));
  gate.changed({ state: "signed-out" });
  await vi.waitFor(() => expect(gate.snapshot()).toBe("ready"));
  expect(clear).toHaveBeenCalledTimes(3);
  expect(calls).toEqual([
    "/auth/game/me",
    "/auth/game/logout",
    "/auth/game/me",
    "/auth/game/logout",
    "/auth/game/me",
    "/auth/game/logout",
  ]);
  stop();
});

it("does not mount a mismatched account or silently replace it", async () => {
  const { gate, calls } = await fixture(403);
  const stop = gate.subscribe(vi.fn<() => void>());
  await vi.waitFor(() => expect(gate.snapshot()).toBe("login"));
  expect(silentSignIn).not.toHaveBeenCalled();
  expect(calls).toEqual(["/auth/game/me", "/auth/game/logout"]);
  stop();
});

it("cancels in-flight session checks before signing out of both products", async () => {
  const service = stubService();
  const { session } = setup();
  await session.getAccount();
  const gate = createGameSession(session, vi.fn<() => void>());
  const original = service.request.getMockImplementation()!;
  const cancelled = vi.fn<() => void>();
  const logout = vi.fn<() => void>();
  service.request.mockImplementation(async (input, init) => {
    if (input === "/auth/game/me") {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          cancelled();
          reject(new Error("aborted"));
        });
      });
    }
    if (input === "/auth/game/logout") {
      logout();
      return Response.json({ ok: true });
    }
    return original(input, init);
  });
  const stop = gate.subscribe(vi.fn<() => void>());
  await vi.waitFor(() =>
    expect(service.request).toHaveBeenCalledWith("/auth/game/me", expect.anything()),
  );
  await session.signOut();
  await vi.waitFor(() => expect(logout).toHaveBeenCalledOnce());
  expect(cancelled).toHaveBeenCalledBefore(logout);
  await vi.waitFor(() => expect(gate.snapshot()).toBe("ready"));
  stop();
});
