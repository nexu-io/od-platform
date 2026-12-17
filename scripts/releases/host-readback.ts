import { readFile } from "node:fs/promises";
import { isRecord } from "../../registry/motion-delivery.ts";
import { RELEASE_DIGEST } from "../../registry/release.ts";
import { fresh, timestamp } from "../env/types.ts";

function freshObservation(value: unknown) {
  if (typeof value !== "string") return false;
  const normalized = timestamp(value);
  return (
    normalized === value.replace(/(T[0-9]{2}:[0-9]{2}:[0-9]{2})Z$/, "$1.000Z") &&
    fresh(normalized, Date.now())
  );
}

export async function checkHostReadback(
  file: string,
  partition: string,
  generation: number,
  image: string,
  fingerprint: string,
  version: string,
) {
  const evidence: unknown = JSON.parse(await readFile(file, "utf8"));
  if (
    !RELEASE_DIGEST.test(image) ||
    !isRecord(evidence) ||
    evidence.partition !== partition ||
    !freshObservation(evidence.observedAt) ||
    evidence.drained !== true ||
    !Array.isArray(evidence.pods) ||
    evidence.pods.length !== 2 ||
    !evidence.pods.every(
      (pod: unknown) =>
        isRecord(pod) &&
        typeof pod.uid === "string" &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(pod.uid) &&
        pod.ready === true &&
        pod.image === image &&
        pod.fingerprint === fingerprint &&
        pod.generation === generation &&
        pod.version === version,
    ) ||
    evidence.pods[0].uid === evidence.pods[1].uid
  )
    throw new Error(
      "Expected drained rollout and fresh matching host readback from two Ready Pods",
    );
}
