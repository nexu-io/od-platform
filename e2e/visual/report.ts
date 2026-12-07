import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Reporter, TestCase, TestResult } from "@playwright/test/reporter";
import { visualRegression } from "../env.ts";
import type { capture } from "./capture.ts";
import { pixelTolerance, visualOutput } from "./profiles.ts";
import type { compareStructure } from "./structure.ts";

type Delta = ReturnType<typeof compareStructure> | null;
interface Row {
  page: string;
  profile: string;
  pixels: number | null;
  legacyPixels: number | null;
  missing: string[];
  captures: Awaited<ReturnType<typeof capture>>["evidence"][];
  deltas: { anonymous: Delta; signedInAgainstPublic: Delta; signedInAgainstLegacy: Delta };
}

const html = (input: string) =>
  input
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const percent = (value: number | null) => (value === null ? "—" : (value * 100).toFixed(2) + "%");

function deltaSummary(delta: Delta) {
  return delta
    ? `+${delta.added.length} / −${delta.removed.length} / ↔${delta.moved.length} / ◇${delta.restyled.length}`
    : "—";
}

function renderRow(row: Row) {
  const dir = `${row.page}/${row.profile}`;
  const captures = row.captures.map(({ target, url, notes, structure }) => {
    const file = `${dir}/${target}.png`;
    return `<figure><figcaption>${html(target)} · ${html(url)} · ${html(structure.themes.join(", ") || "no data-theme")}
      <small>${html(notes.join(" · "))}</small></figcaption>
      <a href="${html(file)}"><img loading="lazy" alt="${html(target)}" src="${html(file)}"></a></figure>`;
  });
  const views = [
    ...(row.pixels !== null ? ["comparison.png", "heatmap.png"] : []),
    ...(row.legacyPixels !== null ? ["legacy-comparison.png", "legacy-heatmap.png"] : []),
    ...(row.captures.length ? ["structure.json"] : []),
  ].map((file) => `<a href="${html(dir + "/" + file)}">${file}</a>`);
  return `<details><summary>${html(row.page)} · ${html(row.profile)} · pixels ${percent(row.pixels)}
    · structural ${deltaSummary(row.deltas.anonymous)}</summary>
    <p>${views.join(" · ")} · signed-in vs public ${deltaSummary(row.deltas.signedInAgainstPublic)}
      · signed-in vs legacy ${deltaSummary(row.deltas.signedInAgainstLegacy)}
      ${row.missing.length ? " · missing " + html(row.missing.join(", ")) : ""}</p>
    <div class="shots">${captures.join("")}</div></details>`;
}

export default class VisualReporter implements Reporter {
  private readonly rows = new Map<string, Promise<Row>>();

  onTestEnd(test: TestCase, result: TestResult) {
    this.rows.set(test.id, this.readRow(test, result));
  }

  private async readRow(test: TestCase, result: TestResult): Promise<Row> {
    const attachment = result.attachments.find(({ name }) => name === "visual-row");
    if (attachment?.path) {
      return JSON.parse(await readFile(attachment.path, "utf8")) as Row;
    }
    const project = test.parent.project()?.name ?? "unknown";
    const { dpr } = visualRegression;
    return {
      page: test.title,
      profile: dpr === 1 ? project : `${project}-dpr${dpr}`,
      pixels: null,
      legacyPixels: null,
      missing: [`Capture ${result.status}`],
      captures: [],
      deltas: { anonymous: null, signedInAgainstPublic: null, signedInAgainstLegacy: null },
    };
  }

  async onEnd() {
    const rows = (await Promise.all(this.rows.values())).toSorted((left, right) =>
      (left.page + left.profile).localeCompare(right.page + right.profile),
    );
    await mkdir(visualOutput, { recursive: true });
    await writeFile(join(visualOutput, "index.html"), renderDocument(rows));
  }
}

function renderDocument(rows: Row[]) {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Motion visual comparison</title><style>
:root{color-scheme:light dark;font:16px system-ui}body{margin:2rem auto;max-width:120rem;padding:0 1rem}
details{border-top:1px solid #777;padding:.75rem 0}summary{cursor:pointer}figure{margin:0;min-width:0}
img{display:block;width:100%;height:auto}small{display:block}.shots{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,18rem),1fr));gap:.75rem}
</style></head><body>
<h1>Motion visual comparison</h1><p>${rows.length} samples. RGB channel tolerance ${pixelTolerance}.
Structural counts show additions, removals, movement and style changes.</p>
${rows.map(renderRow).join("\n")}</body></html>`;
}
