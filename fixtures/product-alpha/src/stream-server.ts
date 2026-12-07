import type { ProductServerContext } from "@opendesignai/contracts";

export { View } from "./stream-view.tsx";

export async function load({ fetchData }: ProductServerContext) {
  const data = await fetchData("preview");
  if (typeof data !== "string") throw new Error("Invalid Alpha preview");
  return data;
}
