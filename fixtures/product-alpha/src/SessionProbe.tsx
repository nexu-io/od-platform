import { useEffect, useState } from "react";
import type { SessionAccount } from "@opendesignai/contracts";
import { useAlpha } from "./context.ts";

export function SessionProbe() {
  const { sdk } = useAlpha();
  const [account, setAccount] = useState<SessionAccount>();
  const [change, setChange] = useState<SessionAccount>();
  const [intent, setIntent] = useState("");
  const [outcome, setOutcome] = useState("");
  const [status, setStatus] = useState("");
  useEffect(() => {
    let live = true;
    const off = sdk.session.on("accountChanged", (next) => {
      setAccount(next);
      setChange(next);
    });
    void sdk.session.getAccount().then((result) => {
      if (live && result.ok) setAccount(result.data);
    });
    void sdk.bridge.capabilities().then((capabilities) => {
      if (live) setStatus(capabilities.find(({ name }) => name === "session")?.status ?? "");
    });
    return () => {
      live = false;
      off();
    };
  }, [sdk]);

  async function requestSignIn() {
    const returnTo = "/alpha/explore?returned=1#resume";
    await sdk.session.savePendingIntent({
      intent: {
        action: "create_project",
        returnTo,
        idempotencyKey: "draft-1",
        data: { prompt: "A comet" },
      },
    });
    await sdk.chrome.requestSignIn({ returnTo });
  }

  async function readIntent() {
    const result = await sdk.session.readPendingIntent();
    setIntent(JSON.stringify(result.ok ? result.data.intent : result.error.code));
  }

  async function reportFailure() {
    const result = await sdk.session.reportAuthFailure({ status: 401, code: "auth_required" });
    setOutcome(JSON.stringify(result.ok ? result.data : result.error.code));
  }

  return (
    <div>
      <output aria-label="Session capability">{status}</output>
      <output aria-label="Product account">{JSON.stringify(account)}</output>
      <output aria-label="Product account event">{JSON.stringify(change)}</output>
      <output aria-label="Pending intent">{intent}</output>
      <output aria-label="Recovery outcome">{outcome}</output>
      <button type="button" onClick={() => void requestSignIn()}>
        Save draft and sign in
      </button>
      <button type="button" onClick={() => void readIntent()}>
        Read intent
      </button>
      <button type="button" onClick={() => void sdk.session.clearPendingIntent().then(readIntent)}>
        Clear intent
      </button>
      <button type="button" onClick={() => void reportFailure()}>
        Report 401
      </button>
    </div>
  );
}
