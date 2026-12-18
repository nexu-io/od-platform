import type { fetchWithHost } from "./fetch-with-host.ts";
import { readIdentity } from "./game-oidc.ts";
import { laneCookies } from "./lane-cookies.ts";

export function accountRollout(
  send: typeof fetchWithHost,
  service: string,
  host: string,
  motion: boolean,
) {
  let active = 0;
  return async ({ headers, signal }: Request) => {
    if (signal.aborted || active >= 32) return;
    for (const name of ["dnt", "sec-gpc"]) {
      if (headers.has(name) && headers.get(name) !== "0") return;
    }
    const cookies = laneCookies(headers, motion);
    if (!cookies?.present) return;
    const sessions = cookies.names.filter((name) => !name.endsWith("_oidc_intent"));
    if (sessions.length !== 1) return;
    active++;
    try {
      const identity = await readIdentity(send, service, cookies.session, signal, host);
      if (signal.aborted || identity instanceof Response) return;
      const { account } = identity;
      if (account.trim() !== account || account.length > 256) return;
      return { routingAccount: account };
    } finally {
      active--;
    }
  };
}
