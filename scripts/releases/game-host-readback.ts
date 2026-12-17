import { readFile } from "node:fs/promises";
import { isRecord } from "../../registry/motion-delivery.ts";
import { RELEASE_DIGEST } from "../../registry/release.ts";

export async function checkGameReadback(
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
    evidence.drained !== true ||
    !Array.isArray(evidence.pods) ||
    evidence.pods.length !== 2 ||
    !evidence.pods.every(
      (pod: unknown) =>
        isRecord(pod) &&
        typeof pod.uid === "string" &&
        /^[a-z0-9-]+$/.test(pod.uid) &&
        pod.ready === true &&
        pod.image === image &&
        pod.fingerprint === fingerprint &&
        pod.generation === generation &&
        pod.version === version,
    ) ||
    evidence.pods[0].uid === evidence.pods[1].uid
  )
    throw new Error("Expected drained rollout and matching Game readback from two Ready Pods");
}
