import type { PublicRegistry } from "@open-design/contracts";

/**
 * Shell v0 frame. B2 replaces this with the frame taken from openmotion
 * (WorkspaceFrame, navigation, account settings) plus the sub-app loader.
 * The shell must never import product source; products arrive through the registry.
 */
export function App({ registry }: { registry: PublicRegistry }) {
  return (
    <div className="od-shell">
      <header className="od-shell__header">
        <strong>OpenDesign</strong>
        <nav aria-label="Products">
          {registry.products.map((product) => (
            <a key={product.name} href={`/${product.name}`}>
              {product.name}
            </a>
          ))}
        </nav>
      </header>
      <main className="od-shell__main">
        {registry.products.length === 0 ? (
          <p data-testid="empty-registry">No products are enabled in this environment.</p>
        ) : (
          <p>Select a product.</p>
        )}
      </main>
    </div>
  );
}
