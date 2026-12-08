import { expect, it, vi } from "vitest";
import { readResponse, readStaticAsset, requestService } from "./service.ts";

it("treats an unreadable JSON body as missing service data", async () => {
  await expect(readResponse(new Response("<html>unavailable</html>"))).resolves.toBeNull();
});

it("treats a rejected fetch as an unavailable service", async () => {
  const send = vi.fn<typeof fetch>().mockRejectedValue(new TypeError("offline"));
  await expect(requestService("/service", {}, send)).resolves.toBeNull();
  expect(send).toHaveBeenCalledOnce();
});

it("reads a content-addressed asset without service credentials or release headers", async () => {
  const send = vi.fn<typeof fetch>().mockResolvedValue(new Response("schema"));
  await expect(readStaticAsset("/assets/schema-aB2_cD3-.jsonl", send)).resolves.toBe("schema");
  expect(send).toHaveBeenCalledExactlyOnceWith("/assets/schema-aB2_cD3-.jsonl", {
    mode: "same-origin",
    credentials: "omit",
    redirect: "error",
    signal: expect.any(AbortSignal),
  });
  send.mockResolvedValueOnce(new Response(null, { status: 404 }));
  await expect(readStaticAsset("/assets/schema-aB2_cD3-.jsonl", send)).resolves.toBeUndefined();
});
