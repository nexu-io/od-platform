import { isPlainObject } from "@opendesignai/contracts";
import { readResponse, requestService, serviceEndpoint } from "../../service.ts";

export type AccessKind = "tokens" | "connections";
type AccessItem = { id: string; name: string; detail?: string; expiresAt?: string };

function accessItem(kind: AccessKind, raw: unknown): AccessItem | undefined {
  if (!isPlainObject(raw)) return;
  if (kind === "tokens" && raw.revokedAt) return;
  const [id, name, detail] =
    kind === "tokens"
      ? [raw.id, raw.name, raw.tokenPrefix]
      : [raw.clientId, raw.clientName, raw.redirectHost];
  if (
    typeof id !== "string" ||
    !id ||
    !id.isWellFormed() ||
    id === "." ||
    id === ".." ||
    typeof name !== "string"
  )
    return;
  return {
    id,
    name,
    ...(typeof detail === "string" && { detail }),
    ...(kind === "tokens" && typeof raw.expiresAt === "string" && { expiresAt: raw.expiresAt }),
  };
}

export async function listAccess(
  service: string | undefined,
  kind: AccessKind,
  signal: AbortSignal,
) {
  const response = await requestService(serviceEndpoint(service, kind), { signal });
  const raw = response?.ok ? await readResponse(response) : null;
  if (!isPlainObject(raw) || !Array.isArray(raw[kind])) return null;
  return raw[kind].flatMap((item: unknown) => {
    const parsed = accessItem(kind, item);
    return parsed ? [parsed] : [];
  });
}

export async function createToken(
  service: string | undefined,
  name: string,
  expiresInDays: number | null,
) {
  const response = await requestService(serviceEndpoint(service, "tokens"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, expiresInDays }),
  });
  const raw = response?.ok ? await readResponse(response) : null;
  return isPlainObject(raw) && typeof raw.token === "string" && raw.token ? raw.token : null;
}

export async function removeAccess(service: string | undefined, kind: AccessKind, id: string) {
  const response = await requestService(
    serviceEndpoint(service, `${kind}/${encodeURIComponent(id)}`),
    {
      method: "DELETE",
    },
  );
  return response?.ok === true;
}
