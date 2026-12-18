import {
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentType,
  type ReactNode,
} from "react";
import icons from "./icons.json" with { type: "json" };
import messages from "./messages.json" with { type: "json" };

const studios = ["gameStudio", "motionStudio", "designStudio"] as const;
const media = ["image", "video"] as const;
type Item =
  | (typeof studios)[number]
  | (typeof media)[number]
  | "create"
  | "explore"
  | "library"
  | "audio"
  | "threeD"
  | "plugins"
  | "mcp";
type LinkProps = {
  to: string;
  current?: boolean;
  className: string;
  children: ReactNode;
  onNavigate: () => void;
};
type Props = {
  locale: string;
  items: Partial<Record<Item, string>>;
  current?: Item | undefined;
  Link: ComponentType<LinkProps>;
  home: string;
  tasks?: ReactNode | ComponentType<{ close: () => void; empty: string }>;
  account: {
    name?: string | undefined;
    menu: ComponentType<{ close: () => void }>;
    signIn?: (() => void) | undefined;
    busy?: boolean;
  };
  offer?: { badge?: ReactNode; perks?: ReactNode[]; action: ReactNode } | undefined;
  links?: Partial<Record<"github" | "community" | "feedback" | "nano" | "wan", string>>;
  search?: ReactNode;
  preferences: {
    get: (key: string) => boolean | undefined;
    set: (key: string, value: boolean) => void;
  };
};

function subscribe(listener: () => void) {
  const query = window.matchMedia("(max-width: 767px)");
  query.addEventListener("change", listener);
  return () => query.removeEventListener("change", listener);
}

function Icon({ name, size = 16 }: { name: keyof typeof icons; size?: number }) {
  const [viewBox, d] = icons[name];
  return (
    <svg width={size} height={size} viewBox={viewBox} aria-hidden="true" fill="currentColor">
      <path
        d={d}
        fillRule={
          name === "create" || name === "createFill" || name === "nano" ? "evenodd" : undefined
        }
      />
    </svg>
  );
}

function Account({
  account,
  labels,
  compact = false,
}: {
  account: Props["account"];
  labels: typeof messages.en;
  compact?: boolean;
}) {
  const id = useId();
  const panel = useRef<HTMLDivElement>(null);
  const Menu = account.menu;
  const guest = !account.name && account.signIn;
  return (
    <>
      {guest && (
        <button
          type="button"
          className="od-side-start"
          disabled={account.busy}
          onClick={account.signIn}
        >
          <Icon name="start" size={14} />
          {labels.start}
        </button>
      )}
      {(!compact || !guest) && (
        <>
          <button
            type="button"
            className={account.name ? "od-side-user" : "od-side-icon"}
            popoverTarget={id}
            aria-label={labels.account}
          >
            {account.name ? (
              <>
                <b>{account.name.slice(0, 1)}</b>
                <span>{account.name}</span>•••
              </>
            ) : (
              <Icon name="account" />
            )}
          </button>
          <div
            ref={panel}
            popover="auto"
            id={id}
            className="od-side-panel"
            aria-label={labels.account}
          >
            <Menu close={() => panel.current?.hidePopover()} />
          </div>
        </>
      )}
    </>
  );
}

function Offer({
  offer,
  labels,
}: {
  offer: NonNullable<Props["offer"]>;
  labels: typeof messages.en;
}) {
  const [open, setOpen] = useState(true);
  return (
    <section className="od-side-offer">
      <div>
        <Icon name="bolt" size={12} />
        <h3>{labels.plan}</h3>
        {offer.badge && <b>{offer.badge}</b>}
        {offer.perks?.length ? (
          <button
            type="button"
            aria-expanded={open}
            aria-label={open ? labels.collapse : labels.expand}
            onClick={() => setOpen(!open)}
          >
            <Icon name="down" size={13} />
          </button>
        ) : null}
      </div>
      {open && offer.perks?.length ? (
        <ul>
          {offer.perks.map((perk, index) => (
            <li key={index}>
              <span>{perk}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {offer.action}
    </section>
  );
}

const filled = {
  create: "createFill",
  explore: "exploreFill",
  library: "libraryFill",
  gameStudio: "gameStudioFill",
  motionStudio: "motionStudioFill",
  designStudio: "designStudioFill",
  image: "imageFill",
  video: "videoFill",
} as const;

export function Sidebar({
  locale,
  Link,
  items,
  current,
  account,
  tasks,
  home,
  links = {},
  offer,
  preferences,
  search,
}: Props) {
  const labels = Object.hasOwn(messages, locale)
    ? messages[locale as keyof typeof messages]
    : messages.en;
  const narrow = useSyncExternalStore(
    subscribe,
    () => window.matchMedia("(max-width: 767px)").matches,
    () => false,
  );
  const [open, setOpen] = useState(() => preferences.get("sidebar.open") ?? true);
  const [expanded, setExpanded] = useState(() => preferences.get("sidebar.studios") ?? false);
  const [query, setQuery] = useState("");
  const drawer = useRef<HTMLDialogElement>(null);
  const finder = useRef<HTMLDialogElement>(null);
  function toggle(value: boolean) {
    if (narrow) {
      if (value) drawer.current?.showModal();
      else drawer.current?.close();
      return;
    }
    setOpen(value);
    preferences.set("sidebar.open", value);
  }
  function close() {
    finder.current?.close();
    drawer.current?.close();
  }
  function find() {
    setQuery("");
    finder.current?.showModal();
  }
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (
        !event.defaultPrevented &&
        (event.metaKey || event.ctrlKey) &&
        event.key.toLowerCase() === "k"
      ) {
        event.preventDefault();
        find();
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  const hasStudios = studios.some((id) => items[id]);
  const row = (id: Item) => {
    const to = items[id];
    if (!to) return null;
    const icon = Object.hasOwn(filled, id) ? filled[id as keyof typeof filled] : undefined;
    const badge = id === "image" ? "nano" : id === "video" ? "wan" : null;
    return (
      <Link
        key={id}
        to={to}
        current={id === current}
        className={"od-side-row od-side-" + id}
        onNavigate={close}
      >
        <span className="od-side-glyph">
          <Icon name={id} />
          {icon && <Icon name={icon} />}
        </span>
        <span className="od-side-label">
          {narrow && id === "explore" ? labels.browse : labels[id]}
        </span>
        {!narrow && id === "gameStudio" && <b className="od-side-hot">HOT</b>}
        {!narrow && badge && (
          <span className="od-side-badge" aria-hidden="true">
            <Icon name={badge} />
            {badge === "nano" ? "Nano Banana 3" : "HappyWan"}
          </span>
        )}
      </Link>
    );
  };
  const group = (title: string, ids: readonly Item[]) =>
    ids.some((id) => items[id]) && (
      <>
        <h2>{title}</h2>
        {ids.map(row)}
      </>
    );
  const Tasks = typeof tasks === "function" ? tasks : null;
  const side = (
    <aside className="od-side" aria-label={labels.navigation}>
      <div className="od-side-head">
        <Link to={home} className="od-side-home" onNavigate={close}>
          <span role="img" aria-label="OpenDesign" />
          {narrow && <small>Beta</small>}
        </Link>
        <button type="button" className="od-side-icon" aria-label={labels.search} onClick={find}>
          <Icon name="search" />
        </button>
        <button
          type="button"
          className="od-side-icon"
          aria-label={labels.close}
          onClick={() => toggle(false)}
        >
          <Icon name="sidebar" />
        </button>
      </div>
      {items.create && <div className="od-side-primary">{row("create")}</div>}
      <div className="od-side-scroll">
        <nav aria-label={labels.navigation}>
          {row("explore")}
          {row("library")}
          {narrow ? (
            <>
              {group(labels.assets, [...media, "audio", "threeD"])}
              {(hasStudios || items.mcp || items.plugins) && <h2>{labels.workspace}</h2>}
              {hasStudios && (
                <button
                  type="button"
                  className="od-side-row"
                  aria-expanded={expanded}
                  onClick={() => {
                    setExpanded(!expanded);
                    preferences.set("sidebar.studios", !expanded);
                  }}
                >
                  <Icon name="studios" />
                  <span className="od-side-label">{labels.studios}</span>
                  <Icon name="down" size={14} />
                </button>
              )}
              {expanded && <div className="od-side-studios">{studios.map(row)}</div>}
              {row("mcp")}
              {row("plugins")}
              {(["nano", "wan"] as const).map(
                (id) =>
                  links[id] && (
                    <a
                      key={id}
                      className={"od-side-row od-side-model od-side-" + id}
                      href={links[id]}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      <Icon name={id} />
                      <span className="od-side-label">
                        {id === "nano" ? "Nano Banana 3" : "HappyWan"}
                      </span>
                      <Icon name="external" size={14} />
                    </a>
                  ),
              )}
            </>
          ) : (
            <>
              {group(labels.studios, studios)}
              {group(labels.generate, media)}
            </>
          )}
        </nav>
        {tasks !== undefined && (
          <section>
            <h2>{labels.tasks}</h2>
            {Tasks ? (
              <Tasks close={close} empty={labels.empty} />
            ) : (
              typeof tasks !== "function" && (tasks ?? <p>{labels.empty}</p>)
            )}
          </section>
        )}
      </div>
      {offer && <Offer offer={offer} labels={labels} />}
      <div className="od-side-foot">
        <div>
          <Account account={account} labels={labels} />
        </div>
        {(["feedback", "community", "github"] as const).map(
          (id) =>
            links[id] && (
              <a
                key={id}
                href={links[id]}
                target="_blank"
                rel="noopener noreferrer"
                className="od-side-icon"
                aria-label={
                  id === "feedback"
                    ? labels.feedback
                    : id === "github"
                      ? "GitHub"
                      : labels.community
                }
              >
                {id === "community" ? (
                  <span className={"od-side-" + labels.community} />
                ) : (
                  <Icon name={id} />
                )}
              </a>
            ),
        )}
      </div>
    </aside>
  );
  return (
    <>
      {(narrow || !open) && (
        <div className="od-side-bar">
          <button
            type="button"
            className="od-side-icon"
            aria-label={labels.open}
            onClick={() => toggle(true)}
          >
            <Icon name="sidebar" />
          </button>
          <span>{current ? labels[current] : "OpenDesign"}</span>
          <Account account={account} labels={labels} compact />
        </div>
      )}
      {narrow ? (
        <dialog
          aria-label={labels.navigation}
          ref={drawer}
          className="od-side-drawer"
          onClick={(e) => {
            if (e.target === e.currentTarget) close();
          }}
        >
          {side}
        </dialog>
      ) : (
        open && side
      )}
      <dialog className="od-side-finder" ref={finder} aria-label={labels.search}>
        <button
          type="button"
          className="od-side-icon"
          aria-label={labels.close}
          onClick={() => finder.current?.close()}
        >
          ×
        </button>
        {search ?? (
          <>
            <input
              type="search"
              aria-label={labels.search}
              placeholder={labels.search}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {(Object.keys(items) as Item[])
              .filter((id) =>
                labels[id].toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
              )
              .map(row)}
          </>
        )}
      </dialog>
    </>
  );
}
