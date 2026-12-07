import type { Page } from "@playwright/test";

export async function pageStructure(
  page: Page,
  recordLabels: boolean,
  maskedSelectors: readonly string[],
) {
  return page.evaluate(
    ({ includeText, masks }) => {
      const query = [
        "nav",
        "header",
        "main",
        "footer",
        "h1",
        "h2",
        "h3",
        "button",
        "a[href]",
        "input",
        "textarea",
        "select",
        "iframe",
        "[role=tab]",
        "[role=dialog]",
        "[role=menu]",
        "[data-template-id]",
        "[data-game-id]",
        ".om-explore-features",
      ].join(",");
      const elements = [...document.querySelectorAll<HTMLElement>(query)].flatMap((element) => {
        const { x, y, width, height } = element.getBoundingClientRect();
        const css = getComputedStyle(element);
        if (
          width === 0 ||
          height === 0 ||
          y >= innerHeight ||
          y + height <= 0 ||
          x >= innerWidth ||
          x + width <= 0 ||
          css.visibility !== "visible" ||
          css.opacity === "0" ||
          masks.some((mask) => element.closest(mask))
        ) {
          return [];
        }
        const kind = element.getAttribute("role") ?? element.localName;
        const text = includeText
          ? (
              element.getAttribute("aria-label") ??
              element.getAttribute("placeholder") ??
              (/^(?:main|header|nav|footer|iframe)$/.test(kind) ? "" : (element.innerText ?? ""))
            )
              .replace(/\s+/g, " ")
              .trim()
              .slice(0, 100)
          : "";
        const stack = document.elementsFromPoint(
          Math.max(0, Math.min(innerWidth - 1, x + width / 2)),
          Math.max(0, Math.min(innerHeight - 1, y + Math.min(20, height / 2))),
        );
        const top = stack[0];
        return [
          {
            kind,
            identity: element.getAttribute("data-testid") ?? "",
            text,
            box: [x, y, width, height].map(Math.round),
            position: css.position,
            zIndex: css.zIndex,
            style: [css.color, css.backgroundColor, css.fontSize],
            covered: Boolean(top && !element.contains(top) && !top.contains(element)),
          },
        ];
      });
      const themes = [...document.querySelectorAll("[data-theme]")].map((node) =>
        node.getAttribute("data-theme"),
      );
      const scripts = [...document.querySelectorAll<HTMLScriptElement>("script[src]")]
        .map((script) => new URL(script.src).pathname)
        .filter((path) => /\/(?:index|Motion[^/]+)-[\w-]+\.js$/.test(path));
      return { elements, themes: [...new Set(themes)], scripts };
    },
    { includeText: recordLabels, masks: maskedSelectors },
  );
}

type Structure = Awaited<ReturnType<typeof pageStructure>>;

export function compareStructure(base: Structure, candidate: Structure, labels: boolean) {
  const remaining = [...candidate.elements];
  const removed = [];
  const moved = [];
  const restyled = [];
  for (const source of base.elements) {
    let index = -1;
    let closest = Infinity;
    for (const [candidateIndex, target] of remaining.entries()) {
      if (target.kind !== source.kind || (labels && target.text !== source.text)) continue;
      const distance = source.box.reduce(
        (sum, value, axis) => sum + Math.abs(value - (target.box[axis] ?? 0)),
        0,
      );
      const sameIdentity = source.identity && target.identity === source.identity;
      const score = sameIdentity ? distance - 1_000_000 : distance;
      if (score < closest) {
        closest = score;
        index = candidateIndex;
      }
    }
    const target = remaining[index];
    if (!target) {
      removed.push(source);
      continue;
    }
    remaining.splice(index, 1);
    if (
      source.box.some((value, axis) => Math.abs(value - (target.box[axis] ?? 0)) > 4) ||
      source.position !== target.position ||
      source.covered !== target.covered
    ) {
      moved.push({ source, target });
    }
    if (source.style.some((value, axis) => value !== target.style[axis])) {
      restyled.push({ source, target });
    }
  }
  return { added: remaining, removed, moved, restyled };
}
