export const designShell = "/design/_shell";
export const designSites = [
  {
    site: "fixed-test",
    partition: "design-mount-fixed-test",
    service: "http://opendesign-mounted-fixed-api.opendesign.svc.cluster.local",
    publisher: "refly-test-od-design-fixed-pointer-publisher",
  },
  {
    site: "shared-test",
    partition: "design-mount-shared-test",
    service: "http://opendesign-mounted-shared-api.opendesign.svc.cluster.local",
    publisher: "refly-test-od-design-shared-pointer-publisher",
  },
] as const;

export function designSite(partition: unknown) {
  return designSites.find((site) => site.partition === partition);
}

export function designPointer(
  partition: unknown,
  environment?: string,
  table?: string,
  region?: string,
) {
  const site = designSite(partition);
  if (
    !site ||
    environment !== "test" ||
    table !== "refly-test-od-release-pointers" ||
    region !== "us-east-1"
  )
    throw new Error("Invalid Design Test partition, table or region");
  return site.partition;
}
