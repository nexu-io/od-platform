import { shellFetch } from "@opendesignai/shell-sdk";
import { isPlainObject, type BillingSummary, type SessionAccount } from "@opendesignai/contracts";
import { billingSummary } from "../billing/summary.ts";
import { readResponse, requestService, serviceEndpoint } from "../service.ts";

export type AccountSummary = {
  mismatch?: "account_mismatch" | "workspace_mismatch";
  account: SessionAccount;
  billing: BillingSummary;
  billingInterval?: string | undefined;
  workspaces: { id: string; name: string }[];
  appUserId?: string | undefined;
  externalWorkspaceId?: string | undefined;
  upgradeHandoff?: boolean | undefined;
  dev?: boolean | undefined;
};

export function accountState(state: SessionAccount["state"], guestMode?: boolean): AccountSummary {
  return {
    account: { state, ...(guestMode !== undefined && { guestMode }) },
    billing: { available: false },
    workspaces: [],
  };
}

function role(value: unknown): value is NonNullable<SessionAccount["workspace"]>["role"] {
  return value === "owner" || value === "admin" || value === "editor" || value === "viewer";
}

function readSummary(raw: unknown): AccountSummary {
  if (!isPlainObject(raw)) return accountState("unavailable");
  const guestMode = typeof raw.guestMode === "boolean" ? raw.guestMode : undefined;
  if (raw.authenticated === false) return signedOut(raw);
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
  const interval = isPlainObject(raw.billing)
    ? (raw.billing.billingInterval ?? raw.billingInterval)
    : raw.billingInterval;
  return {
    account,
    ...((interval === "month" || interval === "year") && { billingInterval: interval }),
    billing: billingSummary(raw.billing),
    workspaces: [...workspaces].map(([id, name]) => ({ id, name })),
    ...(typeof user.appUserId === "string" && user.appUserId && { appUserId: user.appUserId }),
    externalWorkspaceId:
      account.workspace &&
      isPlainObject(activeWorkspace) &&
      typeof activeWorkspace.externalWorkspaceId === "string"
        ? activeWorkspace.externalWorkspaceId
        : undefined,
    upgradeHandoff:
      typeof raw.upgradeHandoffEnabled === "boolean" ? raw.upgradeHandoffEnabled : undefined,
    dev: raw.authMode === "dev",
  };
}

function signedOut(raw: unknown): AccountSummary {
  const data = isPlainObject(raw) ? raw : {};
  return {
    ...accountState("signed-out", typeof data.guestMode === "boolean" ? data.guestMode : undefined),
    ...(typeof data.upgradeHandoffEnabled === "boolean" && {
      upgradeHandoff: data.upgradeHandoffEnabled,
    }),
    ...(typeof data.authMode === "string" && { dev: data.authMode === "dev" }),
  };
}

export function sessionApi(
  product: string | undefined,
  auth: string | undefined,
  send: typeof fetch = shellFetch,
  logoutPrefix = auth,
) {
  const summary = serviceEndpoint(product, "account/summary");
  const workspace = serviceEndpoint(product, "account/workspaces/switch");
  const login = serviceEndpoint(auth, "login");
  const silentComplete = serviceEndpoint(auth, "silent-complete");
  const logout = serviceEndpoint(logoutPrefix, "logout");
  const challenge = serviceEndpoint(auth, "one-tap/challenge");
  const exchange = serviceEndpoint(auth, "one-tap");
  const upgrade = serviceEndpoint(auth, "upgrade-handoff");
  const request = (url: string | undefined, init: RequestInit) => requestService(url, init, send);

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
    silentLoginUrl() {
      if (!login || !silentComplete) return;
      const params = new URLSearchParams({
        returnTo: silentComplete,
        prompt: "none",
        hook_id: "silent_sync",
      });
      return login + "?" + params;
    },
    upgrade,
    async summary(refresh: boolean, signal: AbortSignal): Promise<AccountSummary> {
      const url = summary && (refresh ? `${summary}?refresh=true` : summary);
      const response = await request(url, { signal });
      if (response?.status === 401) return signedOut(await readResponse(response));
      if (response?.status === 403) {
        const body = await readResponse(response);
        if (
          isPlainObject(body) &&
          (body.state === "account_mismatch" || body.state === "workspace_mismatch")
        )
          return { ...accountState("unavailable"), mismatch: body.state };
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

export function optional<T>(operation: () => T): T | undefined {
  try {
    return operation();
  } catch {
    // fail-open: best-effort storage work must not interrupt account transitions.
    return undefined;
  }
}
