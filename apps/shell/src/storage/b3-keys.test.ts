import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import type { StorageArea } from "@opendesignai/contracts";
import { createProductBridge } from "../bridge/product-bridge.ts";
import { storageProvider } from "../bridge/storage.ts";
import { createPersistence, type StorageBackend } from "./persistence.ts";

const filename = String.fromCodePoint(0x7247, 0x6bb5) + " 1.mp4";
const fileHash = createHash("sha256").update(filename).digest("hex");
const samples: [string, StorageArea, ...string[]][] = [
  ["hidden render IDs", "local", "hf-studio-hidden-renders:p_123"],
  [
    "local variable keys for feedback, multipart upload and telemetry",
    "local",
    "hyperframes-studio:feedbackDismissedAt",
    "hyperframes-studio:feedbackAnsweredAt",
    `om:multipart:v1:p_123:${fileHash}:4096:1712345678`,
    "hyperframes-studio:telemetryDisabled",
  ],
  ["debug flags", "local", "hf-studio-debug"],
  ["browser export", "local", "hf-studio-browser-export"],
  ["render settings", "local", "hf-studio-render-settings"],
  ["thumbnail index", "local", "hf-thumbnails-index"],
  ["telemetry notice", "local", "hyperframes-studio:telemetryNoticeShown"],
  ["export upsell", "local", "openmotion.export-upsell.dismissed"],
  ["edit draft", "session", "hf-edit-draft:1.50:24.00"],
  ["feedback asked", "session", "hyperframes-studio:feedbackAskedThisSession"],
  ["session start", "session", "hyperframes-studio:sessionStartFired"],
  ["UI preferences", "local", "hf-studio-ui-preferences"],
  ["per-project UI preferences", "local", "hf-studio-ui-preferences:p_123"],
  ["artifact browser", "local", "opendesign.artifact-browser.v1:s_123"],
  ["template creation", "local", "openmotion.template-guide.v1:sample:create"],
  [
    "conversation, pane and template drafts",
    "local",
    "motion.conversation.draft.v1:s_123",
    "motion-assets-creator-width",
    "openmotion.template-guide.v1:sample",
  ],
  [
    "resizable panes",
    "local",
    "motion-studio-controls-width",
    "motion-asset-filmstrip-width",
    "motion-asset-inspector-width",
  ],
  ["home draft", "local", "motion.home.draft.v1"],
  ["template locale", "local", "motion.studio.locale"],
  ["scenario pool collapsed", "local", "opendesign.scenario.poolCollapsed"],
  ["scenario pool width", "local", "opendesign.scenario.poolWidth"],
  ["scenario workbench width", "local", "opendesign.scenario.workbenchWidth"],
  ["campaign banner", "local", "openmotion.black-friday-banner.dismissed-on"],
  ["local agent handoff", "local", "openmotion.local-agent-handoff.dismissed"],
  ["campaign modal", "session", "od_bf_magi2_modal_seen"],
  ["pending template handoff", "session", "motion.template-handoff.pending"],
  ["template handoff preview", "session", "motion.template-handoff.preview"],
  ["template handoff results", "session", "motion.template-handoff.results"],
  ["session error", "session", "opendesign.session-error:s_123"],
  ["brand story review", "session", "openmotion-brand-story-review"],
];

it.each(samples)("round-trips B3-12 key family %s", async (_name, area, ...keys) => {
  const data = new Map<string, string>();
  const store: StorageBackend = {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, value),
    removeItem: (key) => data.delete(key),
  };
  const persistence = createPersistence({ open: () => store });
  const { bridge } = createProductBridge("motion", [
    storageProvider(persistence.forProduct("motion")),
  ]);
  for (const key of keys) {
    await expect(bridge.invoke("storage@1", "set", { key, area, value: "B3-12" })).resolves.toEqual(
      {
        ok: true,
        data: null,
      },
    );
    expect(data.get(`od.motion.v1.${key}`)).toBe("B3-12");
    await expect(bridge.invoke("storage@1", "get", { key, area })).resolves.toEqual({
      ok: true,
      data: { value: "B3-12" },
    });
  }
});
