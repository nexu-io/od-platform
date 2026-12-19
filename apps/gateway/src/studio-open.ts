import actions from "../../../registry/studio-actions.json" with { type: "json" };
import { isRecord } from "../../../registry/motion-delivery.ts";
import { scenes } from "../../../registry/sidebar-media.ts";
import { studioGame, studioMotion, studioRoot } from "../../../registry/studio.ts";
import { boundedJson, failure } from "./game-session-response.ts";
import type { ProductionSite } from "./production-route.ts";

export const studioOpen = studioRoot + "/open";
const keys = new Set(["product", "template", "skill", "tool", "model", "prompt", "src"]);
const slug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const tools = Object.values(scenes).flat();

function motionId(data: Record<string, unknown>, name: string) {
  if (!Array.isArray(data.items) || data.catalogReady === false) return failure(503);
  if (data.next != null) return failure(409);
  const matches = data.items.filter(
    (item: unknown) =>
      isRecord(item) &&
      typeof item.title === "string" &&
      item.title
        .toLowerCase()
        .normalize("NFKD")
        .replace(/[\u0300-\u036f]/gu, "")
        .replace(/[^a-z0-9]+/gu, "-")
        .replace(/^-|-$/gu, "") === name,
  );
  if (matches.length > 1) return failure(409);
  const id: unknown = matches[0]?.id;
  return typeof id === "string" && /^motion-[\w-]{1,128}$/u.test(id) ? id : failure(404);
}

type Services = { service: string; motion: string };

async function lookup(
  endpoint: string,
  send: (request: Request) => Promise<Response>,
  signal: AbortSignal,
) {
  try {
    const response = await send(
      new Request(endpoint, {
        redirect: "manual",
        signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
      }),
    );
    if (response.status !== 200) {
      await response.body?.cancel();
      return failure([403, 404].includes(response.status) ? 404 : 503);
    }
    const data = await boundedJson(response, 1024 * 1024);
    if (!isRecord(data)) return failure(503);
    return data;
  } catch {
    return failure(503);
  }
}

async function resolveTemplate(
  product: string,
  template: string,
  services: Services,
  send: (request: Request) => Promise<Response>,
  signal: AbortSignal,
) {
  const name = template.replace(/-motion-design$/u, "");
  const query = new URLSearchParams({
    query: name.replaceAll("-", " "),
    locale: "en",
    limit: "20",
  });
  const endpoint =
    product === studioMotion.studio
      ? services.motion + "/motion-api/template-catalog?" + query
      : services.service +
        (product === studioGame.studio
          ? "/cloud-api/games/" + template + "/card"
          : "/motion-api/design/catalog/templates/" + template);
  const data = await lookup(endpoint, send, signal);
  if (data instanceof Response) return data;
  if (product === studioMotion.studio) return motionId(data, name);
  if (product === "design")
    return isRecord(data.template) && data.template.id === template ? template : failure(404);
  return data.id === template && data.source === "template" && data.status === "published"
    ? template
    : failure(404);
}

export async function openStudio(
  url: URL,
  site: ProductionSite,
  services: Services,
  send: (request: Request) => Promise<Response>,
  signal: AbortSignal,
) {
  const params = url.searchParams;
  if (url.search.length > 2048) return failure(400);
  for (const [key, value] of params) {
    if (!keys.has(key) || params.getAll(key).length !== 1 || !/^[\w-]{1,128}$/u.test(value))
      return failure(400);
  }
  const { product, template, skill, tool, src, model, prompt } = Object.fromEntries(params);
  if (
    (product && ![studioGame.studio, studioMotion.studio, "design"].includes(product)) ||
    ((template || skill) && !product) ||
    [template, skill, tool].filter(Boolean).length > 1 ||
    (template && !slug.test(template)) ||
    ((model || prompt) && !tool) ||
    (tool && (!tools.includes(tool) || (product && product !== studioMotion.studio)))
  )
    return failure(400);
  const motion = product === studioMotion.studio || !!tool;
  const game = product === studioGame.studio;
  if (game && skill && !site.forward) return failure(404);
  if (!(motion ? site.motion : game ? site.game : site.forward)) return failure(404);
  let path = motion
    ? studioMotion.home
    : game
      ? studioGame.home
      : studioRoot + (product === "design" ? "/design/" : "/");
  const query = new URLSearchParams();
  if (template && product) {
    const id = await resolveTemplate(product, template, services, send, signal);
    if (id instanceof Response) return id;
    query.set(game ? "game" : "template", id);
  } else if (skill) {
    if (product === "design") {
      const data = await lookup(
        services.service + "/motion-api/design/catalog/skills",
        send,
        signal,
      );
      if (data instanceof Response) return data;
      if (!Array.isArray(data.skills)) return failure(503);
      if (!data.skills.some((item: unknown) => isRecord(item) && item.id === skill))
        return failure(404);
      query.set("skill", skill);
    } else {
      if (!(motion ? actions.motionSkills : actions.gameSkills).includes(skill))
        return failure(404);
      path = (motion ? studioMotion.mountBase : studioRoot) + "/skills/" + skill;
      if (game) query.set("product", studioGame.studio);
    }
  } else if (tool) {
    path = studioMotion.mountBase + (scenes.audio.includes(tool) ? "/audio/" : "/create/") + tool;
    if (prompt) {
      const entry = actions.cinema.find((item) => item.prompt === prompt);
      if (!entry) return failure(404);
      if (entry.tool !== tool) return failure(400);
      query.set("cinemaTemplate", entry.prompt);
    }
    if (model) {
      if (
        ![actions.model.slug, actions.model.id].includes(model) ||
        !actions.cinema.some((item) => item.tool === tool)
      )
        return failure(400);
      query.set("model", actions.model.id);
    }
  }
  if (src) query.set("src", src);
  return new Response(null, {
    status: 302,
    headers: {
      Location: path + (query.size ? "?" + query : ""),
      "Cache-Control": "private, no-store",
      "Referrer-Policy": "no-referrer",
      "X-Robots-Tag": "noindex, nofollow",
    },
  });
}
