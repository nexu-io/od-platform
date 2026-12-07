import { useEffect } from "react";
import type { ShellProduct } from "../products/catalog.ts";

const install = "npm install -D @opendesignai/dev-runtime@alpha";
const panelStyles = `@layer od.components {
  .od-dev-negotiation-panel {
    width: min(100%, 36rem);
    margin-inline: auto;
    padding: 1rem;
    border: 1px solid color-mix(in oklab, currentColor 25%, transparent);
    border-radius: 0.375rem;
    overflow-wrap: anywhere;
  }
  .od-dev-negotiation-panel dt { font-weight: 600; }
  .od-dev-negotiation-panel dd { margin-block-end: 0.5rem; }
}`;

export function DevNegotiationPanel({ product }: { product: ShellProduct }) {
  const { name, negotiation, source } = product;
  const dev = source?.dev;
  useEffect(() => {
    if (!negotiation) return;
    const { outcome, missingRequired, missingOptional, degraded, problems } = negotiation;
    console.warn("[od-dev-runtime] capability negotiation refused", {
      product: name,
      ...dev,
      outcome,
      missingRequired,
      missingOptional,
      degraded,
      problems: problems.map(({ path, message }) => ({ path, message })),
    });
  }, [name, negotiation, dev]);
  if (!negotiation) return null;
  const { outcome, missingRequired, missingOptional, degraded, problems } = negotiation;
  const details = {
    "@opendesignai/dev-runtime": dev?.devRuntimeVersion ?? "Unknown",
    "@opendesignai/contracts": dev?.contractsVersion ?? "Unknown",
    Manifest: dev?.manifestPath ?? "open-design.json",
    Outcome: outcome,
    "Missing required capabilities": missingRequired.join(", ") || "None",
    "Missing optional capabilities": missingOptional.join(", ") || "None",
    "Degraded capabilities": degraded.join(", ") || "None",
  };
  return (
    <aside className="od-dev-negotiation-panel" data-testid="od-dev-negotiation-panel">
      <style data-od-host>{panelStyles}</style>
      <h2>Development negotiation</h2>
      <dl>
        {Object.entries(details).map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {problems.length > 0 && (
        <ul aria-label="Manifest problems">
          {problems.map(({ path, message }, index) => (
            <li key={`${path}-${index}`}>
              <code>{path || "(root)"}</code> {message}
            </li>
          ))}
        </ul>
      )}
      {outcome === "invalid-manifest" ? (
        <p>Fix the manifest problems above, then save the file.</p>
      ) : (
        <p>
          To update the development shell, run <code>{install}</code>. Check the manifest if the
          required capabilities or versions still differ.
        </p>
      )}
    </aside>
  );
}
