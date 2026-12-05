import { isInAppPath, isPlainObject, type SessionAccount } from "@opendesignai/contracts";

export type AccountSummary = {
  account: SessionAccount;
  workspaces: { id: string; name: string }[];
  appUserId?: string | undefined;
  upgradeHandoff?: boolean | undefined;
  dev?: boolean | undefined;
};

export function accountState(state: SessionAccount["state"], guestMode?: boolean): AccountSummary {
  return { account: { state, ...(guestMode !== undefined && { guestMode }) }, workspaces: [] };
}

function role(value: unknown): value is NonNullable<SessionAccount["workspace"]>["role"] {
  return value === "owner" || value === "admin" || value === "editor" || value === "viewer";
}

function readSummary(raw: unknown): AccountSummary {
  if (!isPlainObject(raw)) return accountState("unavailable");
  const guestMode = typeof raw.guestMode === "boolean" ? raw.guestMode : undefined;
  if (raw.authenticated === false) return accountState("signed-out", guestMode);
  const { user, activeWorkspace } = raw;
  if (
    raw.authenticated !== true ||
    !isPlainObject(user) ||
    typeof user.id !== "string" ||
    !user.id
  ) {
    return accountState("unavailable");
  }
  const account: SessionAccount = {
    ...accountState("signed-in", guestMode).account,
    user: {
      id: user.id,
      ...(typeof user.displayName === "string" && { name: user.displayName }),
      ...(typeof user.email === "string" && { email: user.email }),
      ...(typeof user.avatarUrl === "string" && { avatarUrl: user.avatarUrl }),
    },
  };
  if (
    isPlainObject(activeWorkspace) &&
    typeof activeWorkspace.id === "string" &&
    typeof activeWorkspace.name === "string" &&
    role(activeWorkspace.role)
  ) {
    account.workspace = {
      id: activeWorkspace.id,
      name: activeWorkspace.name,
      role: activeWorkspace.role,
    };
  }
  const workspaces = new Map<string, string>();
  if (Array.isArray(raw.workspaces)) {
    for (const workspace of raw.workspaces) {
      if (
        isPlainObject(workspace) &&
        typeof workspace.id === "string" &&
        typeof workspace.name === "string"
      ) {
        workspaces.set(workspace.id, workspace.name);
      }
    }
  }
  if (account.workspace) workspaces.set(account.workspace.id, account.workspace.name);
  return {
    account,
    workspaces: [...workspaces].map(([id, name]) => ({ id, name })),
    ...(typeof user.appUserId === "string" && user.appUserId && { appUserId: user.appUserId }),
    upgradeHandoff: raw.upgradeHandoffEnabled !== false,
    dev: raw.authMode === "dev",
  };
}

function endpoint(prefix: string | undefined, path: string) {
  if (!prefix || !isInAppPath(prefix) || /[?#]/.test(prefix)) return;
  return `${prefix.replace(/\/+$/u, "")}/${path}`;
}

export async function readResponse(response: Response | null): Promise<unknown> {
  try {
    return await response?.json();
  } catch {
    return null;
  }
}

export function sessionApi(
  product: string | undefined,
  auth: string | undefined,
  send: typeof fetch = fetch,
) {
  const summary = endpoint(product, "account/summary");
  const workspace = endpoint(product, "account/workspaces/switch");
  const login = endpoint(auth, "login");
  const silentComplete = endpoint(auth, "silent-complete");
  const logout = endpoint(auth, "logout");
  const challenge = endpoint(auth, "one-tap/challenge");
  const exchange = endpoint(auth, "one-tap");
  const upgrade = endpoint(auth, "upgrade-handoff");
  async function request(url: string | undefined, init: RequestInit = {}) {
    if (!url) return null;
    const timeout = AbortSignal.timeout(15_000);
    try {
      return await send(url, {
        ...init,
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        signal: init.signal ? AbortSignal.any([init.signal, timeout]) : timeout,
      });
    } catch {
      return null;
    }
  }

  function post(url: string | undefined, body?: object, signal?: AbortSignal) {
    return request(url, {
      method: "POST",
      ...(body && { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
      ...(signal && { signal }),
    });
  }

  return {
    configured: summary !== undefined,
    canSignIn: login !== undefined,
    loginUrl: (params: URLSearchParams) => login && `${login}?${params}`,
    silentComplete,
    upgrade,
    async summary(refresh: boolean, signal: AbortSignal) {
      const url = summary && (refresh ? `${summary}?refresh=true` : summary);
      const response = await request(url, { signal });
      if (response?.status === 401) {
        const data: unknown = await readResponse(response);
        const guestMode =
          isPlainObject(data) && typeof data.guestMode === "boolean" ? data.guestMode : undefined;
        return accountState("signed-out", guestMode);
      }
      if (!response?.ok) return accountState("unavailable");
      return readSummary(await readResponse(response));
    },
    logout: () => post(logout),
    switchWorkspace: (workspaceId: string) => post(workspace, { workspaceId }),
    challenge: (attemptId: string, signal: AbortSignal) => post(challenge, { attemptId }, signal),
    exchange: (body: object, signal: AbortSignal) => post(exchange, body, signal),
  };
}
