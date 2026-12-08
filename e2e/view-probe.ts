import type { Page } from "@playwright/test";

export function viewAttributes(page: Page) {
  return page.evaluate(() =>
    Object.fromEntries(
      Object.entries(document.documentElement.dataset).filter(([key]) => key.startsWith("odView")),
    ),
  );
}

export async function readView(page: Page) {
  const dataset = await viewAttributes(page);
  if (dataset.odViewStable !== "true") return null;
  return {
    product: dataset.odViewProduct,
    route: dataset.odViewRoute,
    params: JSON.parse(dataset.odViewParams ?? "{}") as unknown,
  };
}
