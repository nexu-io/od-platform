/** @type {import("@opendesignai/contracts").ProductMount} */
export function mount(el, { bridge, basePath, locale }) {
  const doc = el.ownerDocument;
  const panel = doc.createElement("section");
  panel.lang = locale;
  panel.dataset.testid = "game-test-fixture";
  const heading = doc.createElement("h1");
  heading.textContent = "Game — Test fixture";
  const mountPath = doc.createElement("p");
  mountPath.textContent = `Mount: ${basePath}`;
  const identity = doc.createElement("p");
  identity.textContent = "Product: pending";
  const account = doc.createElement("p");
  account.textContent = "Shell session: pending";
  const tracking = doc.createElement("p");
  tracking.textContent = "Tracking capability: pending";
  const topUp = doc.createElement("button");
  topUp.type = "button";
  topUp.textContent = "Top up credits";
  const checkout = () =>
    void bridge.invoke("billing@1", "openCheckout", {
      hookId: "failure_card_topup",
      entryId: crypto.randomUUID(),
      attribution: { studioId: "game", gateReason: "insufficient_credits", userPlan: "free" },
    });
  topUp.addEventListener("click", checkout);
  const motion = doc.createElement("button");
  motion.type = "button";
  motion.textContent = "Continue with Motion";
  const navigate = () => void bridge.invoke("chrome@1", "navigate", { to: "/motion/explore" });
  motion.addEventListener("click", navigate);
  const renderAccount = (value) => {
    const state = value?.state;
    account.textContent = `Shell session: ${["signed-in", "signed-out", "reauth-required"].includes(state) ? state : "unavailable"}`;
  };
  const unsubscribe = bridge.subscribe("session@1", "accountChanged", renderAccount);
  void bridge.info().then((info) => {
    identity.textContent = `Product: ${info.product}`;
  });
  void bridge.invoke("session@1", "getAccount").then((result) => {
    renderAccount(result.ok ? result.data : undefined);
  });
  void bridge.capabilities().then((capabilities) => {
    const status = capabilities.find(
      ({ name, version }) => name === "tracking" && version.startsWith("1."),
    )?.status;
    tracking.textContent = `Tracking capability: ${status ?? "unavailable"}`;
  });
  panel.append(heading, mountPath, identity, account, tracking, motion, topUp);
  el.append(panel);
  return {
    unmount() {
      unsubscribe();
      topUp.removeEventListener("click", checkout);
      motion.removeEventListener("click", navigate);
      panel.remove();
    },
  };
}
