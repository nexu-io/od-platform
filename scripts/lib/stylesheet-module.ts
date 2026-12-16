export function stylesheetModule(file: string) {
  return `const href = new URL(${JSON.stringify(file)}, import.meta.url).href;
if (![...document.querySelectorAll('link[rel="stylesheet"]')].some(link => !link.hasAttribute("data-od-host") && link.href === href)) {
  await new Promise((resolve, reject) => {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = href;
    link.onload = resolve;
    link.onerror = () => reject(new Error("Could not load stylesheet"));
    document.head.append(link);
  });
}
`;
}
