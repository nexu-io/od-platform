import { useSyncExternalStore } from "react";
import { displayName, type ShellProduct } from "../products/catalog.ts";
import { useShell } from "./context.ts";
import { ShellLink } from "./ShellLink.tsx";

const noProject = { subscribe: () => () => {}, getActive: () => null };

export function Breadcrumb({
  product,
  locale,
  section,
}: {
  product: ShellProduct;
  locale: string;
  section?: { href: string; label: string } | undefined;
}) {
  const { projects = noProject, sessions } = useShell();
  const active = useSyncExternalStore(projects.subscribe, projects.getActive, projects.getActive);
  const mounted = useSyncExternalStore(sessions.subscribe, sessions.mounted, sessions.mounted);
  const project = mounted === product.name ? active : null;
  const name = displayName(product, locale);
  const parent = section?.href !== product.basePath ? section : undefined;
  const label = project ? project.title?.trim() || project.id : parent?.label;
  return (
    <nav aria-label="Breadcrumb" className="od-breadcrumb">
      <ol>
        <li>
          <ShellLink to="/">OpenDesign</ShellLink>
        </li>
        <li>
          {label ? (
            <ShellLink to={product.basePath}>{name}</ShellLink>
          ) : (
            <span aria-current="page">{name}</span>
          )}
        </li>
        {project && parent && (
          <li>
            <ShellLink to={parent.href}>{parent.label}</ShellLink>
          </li>
        )}
        {label && <li aria-current="page">{label}</li>}
      </ol>
    </nav>
  );
}
