import { useEffect, useState } from "react";
import { useAlpha } from "./context.ts";

export function BillingProbe() {
  const { sdk } = useAlpha();
  const [summary, setSummary] = useState("");
  const [summaryChanged, setSummaryChanged] = useState("");
  const [catalogChanges, setCatalogChanges] = useState(0);
  const [catalog, setCatalog] = useState("");
  const [cap, setCap] = useState("");
  const [checkout, setCheckout] = useState("");
  const [settingsResult, setSettingsResult] = useState("");
  useEffect(
    () =>
      sdk.billing.on("summaryChanged", (value) => {
        setSummaryChanged(JSON.stringify(value));
      }),
    [sdk],
  );
  useEffect(
    () =>
      sdk.models?.on("catalogChanged", () => {
        setCatalogChanges((count) => count + 1);
      }),
    [sdk],
  );

  return (
    <section>
      <output aria-label="Billing capability">{String(sdk.available("billing@1"))}</output>
      <output aria-label="Models capability">{String(sdk.available("models@1"))}</output>
      <output aria-label="Billing summary">{summary}</output>
      <output aria-label="Billing summary changed">{summaryChanged}</output>
      <output aria-label="Model catalog">{catalog}</output>
      <output aria-label="Catalog changes">{catalogChanges}</output>
      <output aria-label="Resolution cap">{cap}</output>
      <output aria-label="Checkout result">{checkout}</output>
      <output aria-label="Settings result">{settingsResult}</output>
      {["models", "appearance", "unlisted"].map((section) => (
        <button
          key={section}
          type="button"
          onClick={() =>
            void sdk.chrome
              .openSettings({ section })
              .then((result) => setSettingsResult(result.ok ? "opened" : result.error.code))
          }
        >
          Open {section} settings
        </button>
      ))}
      <button
        type="button"
        onClick={() =>
          void sdk.billing.getSummary().then((result) => setSummary(JSON.stringify(result)))
        }
      >
        Read summary
      </button>
      <button
        type="button"
        onClick={() =>
          void sdk.billing
            .getSummary({ refresh: true })
            .then((result) => setSummary(JSON.stringify(result)))
        }
      >
        Refresh summary
      </button>
      <button
        type="button"
        onClick={() =>
          void sdk.billing
            .getResolutionCap({ modelId: "vendor/model?x=1" })
            .then((result) => setCap(JSON.stringify(result)))
        }
      >
        Read resolution cap
      </button>
      <button
        type="button"
        onClick={() =>
          void sdk.models?.listModels().then((result) => setCatalog(JSON.stringify(result)))
        }
      >
        List models
      </button>
      <button
        type="button"
        onClick={() =>
          void sdk.models
            ?.listModels({ kind: "video", refresh: true })
            .then((result) => setCatalog(JSON.stringify(result)))
        }
      >
        Refresh video models
      </button>
      <button
        type="button"
        onClick={() =>
          void sdk.billing
            .openCheckout({
              hookId: "bf_banner",
              attribution: { campaignId: "black_friday_2026", placement: "shell.banner" },
            })
            .then((result) => setCheckout(JSON.stringify(result)))
        }
      >
        Open campaign checkout
      </button>
      <button
        type="button"
        onClick={() =>
          void sdk.billing
            .openCheckout({
              url: "https://pricing.example.test.untrusted.example/pricing",
            })
            .then((result) => setCheckout(JSON.stringify(result)))
        }
      >
        Open untrusted checkout
      </button>
      <button
        type="button"
        onClick={() =>
          void sdk.billing.openCheckout({
            url: "https://console.example.test/cloud/dashboard?billing=plan",
          })
        }
      >
        Open billing console
      </button>
      <button
        type="button"
        onClick={() =>
          void sdk.billing.openUpgrade({
            mode: "upgrade",
            hookId: "studio_res_gate",
            attribution: { userPlan: "plus", modality: "video", gateReason: "resolution_locked" },
          })
        }
      >
        Open upgrade dialog
      </button>
      <button
        type="button"
        onClick={() =>
          void sdk.billing.openUpgrade({
            mode: "guest",
            hookId: "private_link_gate",
            returnTo: "/alpha/explore?after=sign-in",
          })
        }
      >
        Open sign-in dialog
      </button>
    </section>
  );
}
