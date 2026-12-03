// A well-behaved product: plain DOM, styles scoped to its root, every effect undone on unmount.
const STYLE = `[data-od-product="acme"] h1 { margin: 0; font-size: 20px }
.acme-button { padding: 4px 8px }`;

/** @type {import("@open-design/contracts").ProductMount} */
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

  const render = (locale) => {
    heading.textContent = locale.startsWith("zh") ? "你好，Acme" : "Hello, Acme";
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
      style.remove();
    },
  };
}
