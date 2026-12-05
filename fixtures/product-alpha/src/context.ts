import type { MountContext } from "@opendesignai/contracts";
import type { ShellSdk } from "@opendesignai/shell-sdk";
import { createContext, useContext, useEffect } from "react";

export const AlphaContext = createContext<{ sdk: ShellSdk; ctx: MountContext } | null>(null);

export function useAlpha(): { sdk: ShellSdk; ctx: MountContext } {
  const value = useContext(AlphaContext);
  if (!value) throw new Error("useAlpha() outside alpha");
  return value;
}

/** Sets the page title through `chrome@1`, the only way a product may (contract §4). */
export function useTitle(title: string): void {
  const { sdk } = useAlpha();
  useEffect(() => {
    void sdk.chrome.setTitle({ title });
  }, [sdk, title]);
}
