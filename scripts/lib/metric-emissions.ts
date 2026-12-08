import { parseSync, Visitor, type ObjectExpression, type Node, type Expression } from "oxc-parser";

function property(object: ObjectExpression | undefined, name: string) {
  for (const entry of object?.properties ?? []) {
    if (
      entry.type === "Property" &&
      ((entry.key.type === "Identifier" && !entry.computed && entry.key.name === name) ||
        (entry.key.type === "Literal" && entry.key.value === name))
    )
      return entry.value;
  }
}

function objectLiteral(node: Node | undefined) {
  return node?.type === "ObjectExpression" ? node : undefined;
}

function isMetrics(node: Expression) {
  return (
    (node.type === "Identifier" && node.name === "metrics") ||
    (node.type === "MemberExpression" &&
      !node.computed &&
      node.property.type === "Identifier" &&
      node.property.name === "metrics")
  );
}

export function metricEmissions(path: string, text: string) {
  const { program, errors } = parseSync(path, text);
  if (errors.length) throw new Error(`Cannot inspect metrics in ${path}`);
  const emissions: { name: string; labels: string[]; line: number }[] = [];
  function record(node: Node, name: Node | undefined, attributes: ObjectExpression | undefined) {
    emissions.push({
      name:
        name?.type === "Literal" && typeof name.value === "string"
          ? name.value
          : name?.type === "TemplateLiteral"
            ? text.slice(name.start + 1, name.end - 1)
            : "<unresolved metric>",
      labels: ["snapshot", "app"].filter((label) => property(attributes, label) !== undefined),
      line: text.slice(0, node.start).split("\n").length,
    });
  }
  new Visitor({
    CallExpression(node) {
      const callee = node.callee;
      if (
        callee.type === "MemberExpression" &&
        !callee.computed &&
        callee.property.type === "Identifier" &&
        ["count", "distribution", "gauge"].includes(callee.property.name) &&
        isMetrics(callee.object)
      ) {
        const options = objectLiteral(node.arguments[2]);
        record(node, node.arguments[0], objectLiteral(property(options, "attributes")));
      }
    },
    ObjectExpression(node) {
      const name = property(node, "metric");
      if (name) record(node, name, node);
    },
  }).visit(program);
  return emissions;
}
