// A well-behaved product: plain DOM, styles scoped to its root, every effect undone on unmount.
import { MESSAGES } from "./messages.js";

const STYLE = `[data-od-product="acme"] h1 { margin: 0; font-size: 20px }
.acme-button { padding: 4px 8px }`;

// Where the shell presents the app. A mode this product does not know is treated as `web`.
const MODES = ["web", "desktop", "embedded"];

/** @type {import("@opendesignai/contracts").ProductMount} */
export async function mount(el, ctx) {
  const { bridge } = ctx;
  const style = document.createElement("style");
  style.textContent = STYLE;
  document.head.append(style);

  const heading = document.createElement("h1");
  const button = document.createElement("button");
  button.className = "acme-button";
  button.textContent = "Explore";
  button.addEventListener("click", () => {
    void bridge.invoke("chrome@1", "navigate", { to: "/explore" });
  });
  el.append(heading, button);
  // The shell mounts every product once, on /<name>; the product's router uses it as basename.
  el.dataset.basePath = ctx.basePath;
  el.dataset.mode = MODES.includes(ctx.env.mode) ? ctx.env.mode : "web";

  // Copy comes from the catalog by the locale's language (`zh-CN` → `zh`), English otherwise.
  const render = (locale) => {
    const messages = MESSAGES.get(locale.split("-")[0]) ?? MESSAGES.get("en");
    heading.textContent = messages.greeting;
  };
  render(ctx.locale);
  const offLocale = bridge.subscribe("i18n@1", "localeChanged", (payload) =>
    render(payload.locale),
  );

  await bridge.invoke("chrome@1", "setTitle", { title: "Acme" });
  await bridge.invoke("storage@1", "set", { key: "last-visit", value: String(Date.now()) });
  await bridge.invoke("tracking@1", "track", {
    event: "acme_opened",
    properties: { locale: ctx.locale },
  });
  const capabilities = await bridge.capabilities();
  if (capabilities.some((c) => c.name === "models" && c.status !== "unavailable")) {
    const models = await bridge.invoke("models@1", "listModels", { kind: "image" });
    if (models.ok) el.dataset.models = String(models.data.models.length);
  }

  return {
    unmount() {
      offLocale();
      el.replaceChildren();
      delete el.dataset.models;
      delete el.dataset.basePath;
      delete el.dataset.mode;
      style.remove();
    },
  };
}
