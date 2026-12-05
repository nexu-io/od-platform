// @vitest-environment happy-dom
import { createFakeHost, type FakeHost } from "@opendesignai/contracts/testing";
import { StrictMode, type ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { ShellProvider, useRouteDocumentTitle } from "./index.ts";
import { render } from "./render.fixture.ts";

function Page({ title, children }: { title: string | null | undefined; children?: ReactNode }) {
  useRouteDocumentTitle(title);
  return <section>{children}</section>;
}

const titles = (host: FakeHost) =>
  host.calls
    .filter((call) => call.kind === "invoke" && call.method === "setTitle")
    .map((call) => (call.kind === "invoke" ? (call.params as { title?: unknown }).title : null));

afterEach(() => {
  document.body.replaceChildren();
});

describe("useRouteDocumentTitle", () => {
  it("sends one title when StrictMode replays the mount effects", async () => {
    const host = createFakeHost({ product: "acme" });
    const view = await render(
      <StrictMode>
        <ShellProvider context={host.context()}>
          <Page title="Library" />
        </ShellProvider>
      </StrictMode>,
    );
    expect(titles(host)).toEqual(["Library"]);
    await view.unmount();
    expect(titles(host)).toEqual(["Library", null]);
  });

  it("sets the title through chrome@1 while mounted and restores the shell's on unmount", async () => {
    const host = createFakeHost({ product: "acme" });
    const view = await render(
      <ShellProvider context={host.context()}>
        <Page title="Super Agent — OpenDesign" />
      </ShellProvider>,
    );
    expect(host.state.title).toBe("Super Agent — OpenDesign");
    await view.unmount();
    expect(host.state.title).toBeNull();
    expect(titles(host)).toEqual(["Super Agent — OpenDesign", null]);
  });

  it("stacks titles: the latest shows, and the one below returns when it unmounts", async () => {
    const host = createFakeHost({ product: "acme" });
    const context = host.context(); // the shell passes one context per mount
    const tree = (inner: boolean) => (
      <ShellProvider context={context}>
        <Page title="Library">{inner ? <Page title="Template" /> : null}</Page>
      </ShellProvider>
    );
    const view = await render(tree(false));
    await view.rerender(tree(true));
    expect(host.state.title).toBe("Template");
    await view.rerender(tree(false));
    expect(host.state.title).toBe("Library");
    await view.unmount();
    expect(titles(host)).toEqual(["Library", "Template", "Library", null]);
  });

  it("follows a changing title and ignores empty ones", async () => {
    const host = createFakeHost({ product: "acme" });
    const context = host.context();
    const tree = (title: string | null | undefined) => (
      <ShellProvider context={context}>
        <Page title={title} />
      </ShellProvider>
    );
    const view = await render(tree(""));
    await view.rerender(tree(null));
    await view.rerender(tree(undefined));
    expect(titles(host)).toEqual([]);
    await view.rerender(tree("Skills"));
    await view.rerender(tree("Brand Kit"));
    expect(host.state.title).toBe("Brand Kit");
    await view.unmount();
    expect(titles(host)).toEqual(["Skills", "Brand Kit", null]);
  });

  it("never writes document.title, and does nothing outside a ShellProvider", async () => {
    document.title = "Shell";
    const view = await render(<Page title="Product" />);
    expect(document.title).toBe("Shell");
    await view.unmount();
    const host = createFakeHost({ product: "acme" });
    const inShell = await render(
      <ShellProvider context={host.context()}>
        <Page title="Product" />
      </ShellProvider>,
    );
    expect(document.title).toBe("Shell");
    await inShell.unmount();
  });
});
