import { isAppsExit } from "../../../../registry/local-sidebar.ts";
import type { MouseEvent, ReactNode } from "react";
import { motionExit } from "../routing/motion.ts";
import { useShell } from "./context.ts";

/** A link the shell's navigation follows (leave guards, product sync); a plain link otherwise. */
export function ShellLink(props: {
  to: string;
  className?: string;
  current?: boolean;
  onNavigate?: (trigger: "keyboard" | "pointer") => void;
  "data-menu-row"?: boolean;
  children: ReactNode;
}) {
  const { navigation, mount, history, sidebar } = useShell();
  const exit = mount && motionExit(mount, props.to, history.href());
  const onClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      return;
    }
    event.preventDefault();
    props.onNavigate?.(event.detail === 0 ? "keyboard" : "pointer");
    if (sidebar?.appsLinks && isAppsExit(props.to))
      navigation.navigate(props.to, { appsExit: true });
    else navigation.navigate(props.to);
  };
  return (
    <a
      href={exit ?? props.to}
      referrerPolicy={sidebar?.appsLinks && isAppsExit(props.to) ? "no-referrer" : undefined}
      className={props.className}
      aria-current={props.current ? "page" : undefined}
      data-menu-row={props["data-menu-row"]}
      onClick={onClick}
    >
      {props.children}
    </a>
  );
}
