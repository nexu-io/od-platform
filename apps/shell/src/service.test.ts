import { expect, it, vi } from "vitest";
import { readResponse, requestService } from "./service.ts";

it("treats an unreadable JSON body as missing service data", async () => {
  await expect(readResponse(new Response("<html>unavailable</html>"))).resolves.toBeNull();
});

it("treats a rejected fetch as an unavailable service", async () => {
  const send = vi.fn<typeof fetch>().mockRejectedValue(new TypeError("offline"));
  await expect(requestService("/service", {}, send)).resolves.toBeNull();
  expect(send).toHaveBeenCalledOnce();
});
