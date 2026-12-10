import { productApiPrefix, resolveProductPath, type ProductMount } from "@opendesignai/contracts";
import { connectShell, shellFetch } from "@opendesignai/shell-sdk";
import manifest from "../game.open-design.json" with { type: "json" };

export const mount: ProductMount = async (el, ctx) => {
  const sdk = await connectShell(ctx.bridge);
  await sdk.tracking.track({ event: "hosting_fixture_opened" });
  const style = document.createElement("style");
  style.textContent = `[data-od-product="${manifest.name}"] .fixture-project { padding: 12px; }`;
  const link = document.createElement("a");
  link.className = "fixture-project";
  link.href = resolveProductPath(ctx.basePath, "/editor/fixture");
  link.textContent = "Open fixture project";
  const button = document.createElement("button");
  button.textContent = "Read fixture API";
  const controller = new AbortController();
  button.addEventListener(
    "click",
    () => {
      void shellFetch(`${productApiPrefix(manifest.name)}/fixture-projects`, {
        credentials: "same-origin",
        mode: "same-origin",
        redirect: "error",
        signal: controller.signal,
      }).then(
        (response) => {
          if (!controller.signal.aborted)
            button.textContent = response.ok ? "Fixture API ready" : "Fixture API unavailable";
        },
        () => {
          if (!controller.signal.aborted) button.textContent = "Fixture API unavailable";
        },
      );
    },
    { signal: controller.signal },
  );
  const markLocale = (locale: string) => {
    link.lang = locale;
  };
  markLocale(ctx.locale);
  const off = sdk.i18n.on("localeChanged", ({ locale }) => markLocale(locale));
  document.head.append(style);
  el.append(link, button);
  return {
    unmount() {
      controller.abort();
      off();
      el.replaceChildren();
      style.remove();
    },
  };
};
