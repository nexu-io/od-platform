import {
  hostErr,
  hostOk,
  isHostInvokeResult,
  type CapabilityId,
  type HostInvokeResult,
  type UniversalHostBridge,
} from "@opendesignai/contracts";

export async function invoke(
  bridge: UniversalHostBridge,
  id: CapabilityId,
  method: string,
  params: Record<string, unknown> | undefined,
): Promise<HostInvokeResult> {
  try {
    const result: unknown = await bridge.invoke(id, method, params);
    return isHostInvokeResult(result)
      ? result
      : hostErr("INTERNAL_ERROR", `the shell returned a malformed result for ${id} ${method}`);
  } catch (error) {
    return hostErr("INTERNAL_ERROR", error instanceof Error ? error.message : String(error));
  }
}

export async function invokeLeaveConfirmation(
  bridge: UniversalHostBridge,
  requestId: string,
): Promise<HostInvokeResult<null>> {
  const result = await invoke(bridge, "chrome@1", "confirmLeave", { requestId });
  if (!result.ok) return result;
  return result.data === null
    ? hostOk(null)
    : hostErr("INTERNAL_ERROR", "chrome@1 confirmLeave returned non-null data");
}
