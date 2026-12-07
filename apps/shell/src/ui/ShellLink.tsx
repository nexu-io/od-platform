import type { MouseEvent, ReactNode } from "react";
import { useShell } from "./context.ts";

/** A link the shell's navigation follows (leave guards, product sync); a plain link otherwise. */
export function ShellLink(props: {
  to: string;
  className?: string;
  current?: boolean;
  onNavigate?: () => void;
  children: ReactNode;
}) {
  const { navigation } = useShell();
  const onClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      return;
    }
    event.preventDefault();
    props.onNavigate?.();
    navigation.navigate(props.to);
  };
  return (
    <a
      href={props.to}
      className={props.className}
      aria-current={props.current ? "page" : undefined}
      onClick={onClick}
    >
      {props.children}
    </a>
  );
}
