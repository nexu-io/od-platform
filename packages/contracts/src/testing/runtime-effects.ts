interface RuntimeEffects {
  storage: string[];
  listeners: string[];
  timers: string[];
  history: string[];
  customElements: string[];
}

interface RuntimeWatcher {
  captureMounted(): void;
  finish(): RuntimeEffects;
}

type Restore = () => void;
type Track = (details: string[]) => void;

export function watchRuntimeEffects(doc: Document, basePath: string): RuntimeWatcher | undefined {
  const view = doc.defaultView;
  if (!view) return undefined;

  const effects: RuntimeEffects = {
    storage: [],
    listeners: [],
    timers: [],
    history: [],
    customElements: [],
  };
  const restore: Restore[] = [];
  const findLeftovers: Restore[] = [];
  const storages: Restore[] = [];
  const globals = globalThis.document === doc ? globalThis : undefined;

  try {
    for (const name of ["localStorage", "sessionStorage"] as const) {
      const storage = watchStorage(view, globals, name, effects.storage, restore, findLeftovers);
      if (storage) storages.push(storage);
    }
    watchListeners(view, "window", globals, effects.listeners, restore, findLeftovers);
    watchListeners(doc, "document", undefined, effects.listeners, restore, findLeftovers);
    watchTimers(view, globals, effects.timers, restore, findLeftovers);
    watchHistory(view, basePath, effects.history, restore);
    if (view.customElements) {
      const registry = view.customElements;
      const define = registry.define;
      restore.push(
        replaceValue(
          registry,
          "define",
          function (this: CustomElementRegistry, ...args: Parameters<typeof define>) {
            define.apply(this, args);
            effects.customElements.push(`customElements.define(${args[0]})`);
          },
        ),
      );
    }
  } catch (error) {
    for (const reset of restore.toReversed()) reset();
    throw error;
  }

  function captureMounted(): void {
    for (const inspect of storages) inspect();
  }

  return {
    captureMounted,
    finish() {
      try {
        captureMounted();
        for (const inspect of findLeftovers) inspect();
        return effects;
      } finally {
        for (const reset of restore.toReversed()) reset();
      }
    },
  };
}

function replaceValue(object: object, name: string, value: unknown): Restore {
  const original = Object.getOwnPropertyDescriptor(object, name);
  Object.defineProperty(object, name, { configurable: true, writable: true, value });
  return () => {
    if (original) Object.defineProperty(object, name, original);
    else Reflect.deleteProperty(object, name);
  };
}

function watchStorage(
  view: Window,
  globals: typeof globalThis | undefined,
  name: "localStorage" | "sessionStorage",
  details: string[],
  restore: Restore[],
  findLeftovers: Restore[],
): Restore | undefined {
  let storage: Storage;
  try {
    storage = view[name];
  } catch {
    return undefined;
  }
  if (!storage) return undefined;

  const before = storageEntries(storage);
  const record = (operation: string): void => {
    const detail = `${name}.${operation}`;
    if (!details.includes(detail)) details.push(detail);
  };
  const methods = new Map<PropertyKey, unknown>();
  const proxy = new Proxy(storage, {
    get(target, key) {
      if (methods.has(key)) return methods.get(key);
      const value: unknown = Reflect.get(target, key, target);
      if (typeof value !== "function") return value;
      const method = (...args: unknown[]): unknown => {
        const result: unknown = Reflect.apply(value, target, args);
        if (key === "setItem" || key === "removeItem" || key === "clear") record(`${key}()`);
        return result;
      };
      methods.set(key, method);
      return method;
    },
    set(target, key, value) {
      const changed = Reflect.set(target, key, value, target);
      if (changed) record("named property write");
      return changed;
    },
    deleteProperty(target, key) {
      const changed = Reflect.deleteProperty(target, key);
      if (changed) record("named property delete");
      return changed;
    },
  });
  restore.push(replaceValue(view, name, proxy));
  if (globals && !Object.is(globals, view)) restore.push(replaceValue(globals, name, proxy));

  let observedChange = false;
  findLeftovers.push(() => {
    const after = storageEntries(storage);
    if (!sameStorage(before, after)) {
      for (const key of after.keys()) if (!before.has(key)) storage.removeItem(key);
      for (const [key, value] of before) if (after.get(key) !== value) storage.setItem(key, value);
    }
    if (observedChange && !details.some((detail) => detail.startsWith(`${name}.`)))
      record("contents changed");
  });
  return () => {
    observedChange ||= !sameStorage(before, storageEntries(storage));
  };
}

function storageEntries(storage: Storage): Map<string, string> {
  const entries = new Map<string, string>();
  for (let i = 0; i < storage.length; i += 1) {
    const key = storage.key(i);
    if (key === null) continue;
    const value = storage.getItem(key);
    if (value !== null) entries.set(key, value);
  }
  return entries;
}

function sameStorage(before: Map<string, string>, after: Map<string, string>): boolean {
  return (
    before.size === after.size && [...before].every(([key, value]) => after.get(key) === value)
  );
}

type Listener = EventListenerOrEventListenerObject;
type ListenerOptions = boolean | AddEventListenerOptions | undefined;

interface Registration {
  type: string;
  listener: Listener;
  capture: boolean;
  signal: AbortSignal | undefined;
  dispatch: EventListener;
}

function captureFlag(options: ListenerOptions): boolean {
  return typeof options === "boolean" ? options : (options?.capture ?? false);
}

function watchListeners(
  target: EventTarget,
  label: "window" | "document",
  globals: typeof globalThis | undefined,
  details: string[],
  restore: Restore[],
  findLeftovers: Restore[],
): void {
  const registrations = new Set<Registration>();
  const add = target.addEventListener;
  const remove = target.removeEventListener;
  const reactMarkers = label === "document" ? new Set(Object.getOwnPropertyNames(target)) : null;
  const find = (type: string, listener: Listener, capture: boolean): Registration | undefined =>
    [...registrations].find(
      (registration) =>
        registration.type === type &&
        registration.listener === listener &&
        registration.capture === capture,
    );

  const addListener = (
    type: string,
    listener: Listener | null,
    options?: ListenerOptions,
  ): void => {
    if (!listener) return;
    const capture = captureFlag(options);
    if (
      reactMarkers &&
      type === "selectionchange" &&
      !capture &&
      typeof listener === "function" &&
      listener.name.startsWith("bound ")
    ) {
      const marker = Object.getOwnPropertyNames(target).find(
        (key) =>
          key.startsWith("_reactListening") &&
          !reactMarkers.has(key) &&
          Object.getOwnPropertyDescriptor(target, key)?.value === true,
      );
      if (marker) {
        // React installs one delegated listener per renderer and document, shared by its roots.
        add.call(target, type, listener, options);
        reactMarkers.add(marker);
        return;
      }
    }
    const previous = find(type, listener, capture);
    if (previous && !previous.signal?.aborted) return;
    if (previous) registrations.delete(previous);
    const flags = typeof options === "object" ? options : undefined;
    if (flags?.signal?.aborted) return;
    const registration: Registration = {
      type,
      listener,
      capture,
      signal: flags?.signal,
      dispatch(event) {
        if (flags?.once) registrations.delete(registration);
        if (typeof listener === "function") listener.call(target, event);
        else listener.handleEvent(event);
      },
    };
    add.call(target, type, registration.dispatch, options);
    registrations.add(registration);
  };

  const removeListener = (
    type: string,
    listener: Listener | null,
    options?: ListenerOptions,
  ): void => {
    if (!listener) return;
    const capture = captureFlag(options);
    const registration = find(type, listener, capture);
    remove.call(target, type, registration?.dispatch ?? listener, capture);
    if (registration) registrations.delete(registration);
  };
  restore.push(replaceValue(target, "addEventListener", addListener));
  restore.push(replaceValue(target, "removeEventListener", removeListener));
  if (globals && !Object.is(globals, target)) {
    restore.push(replaceValue(globals, "addEventListener", addListener));
    restore.push(replaceValue(globals, "removeEventListener", removeListener));
  }
  findLeftovers.push(() => {
    for (const registration of registrations) {
      const { type, capture, signal, dispatch } = registration;
      if (!signal?.aborted) details.push(`${label}: ${type}${capture ? " (capture)" : ""}`);
      remove.call(target, type, dispatch, capture);
    }
  });
}

type TimerHandle = number | ReturnType<typeof setTimeout>;
type TimerCallback = string | ((...args: unknown[]) => unknown);

interface TimerHost {
  setTimeout(callback: TimerCallback, delay?: number, ...args: unknown[]): TimerHandle;
  setInterval(callback: TimerCallback, delay?: number, ...args: unknown[]): TimerHandle;
  clearTimeout(handle?: TimerHandle): void;
  clearInterval(handle?: TimerHandle): void;
}

function watchTimers(
  view: Window,
  globals: typeof globalThis | undefined,
  details: string[],
  restore: Restore[],
  findLeftovers: Restore[],
): void {
  const targets = globals && !Object.is(globals, view) ? [view, globals] : [view];
  const report: Track[] = [];
  for (const target of targets) {
    const timers = target as unknown as TimerHost;
    const pending = new Map<TimerHandle, "setTimeout" | "setInterval">();
    const clearTimeout = timers.clearTimeout.bind(timers);
    const clearInterval = timers.clearInterval.bind(timers);

    for (const name of ["setTimeout", "setInterval"] as const) {
      const set = timers[name].bind(timers);
      restore.push(
        replaceValue(
          target,
          name,
          (callback: TimerCallback, delay?: number, ...args: unknown[]) => {
            let handle: TimerHandle;
            const dispatch =
              typeof callback === "function" && name === "setTimeout"
                ? function (this: unknown, ...params: unknown[]) {
                    pending.delete(handle);
                    return callback.apply(this, params);
                  }
                : callback;
            handle = set(dispatch, delay, ...args);
            pending.set(handle, name);
            return handle;
          },
        ),
      );
    }
    for (const [name, clear] of [
      ["clearTimeout", clearTimeout],
      ["clearInterval", clearInterval],
    ] as const) {
      restore.push(
        replaceValue(target, name, (handle?: TimerHandle) => {
          clear(handle);
          if (handle !== undefined) pending.delete(handle);
        }),
      );
    }
    report.push((found) => {
      for (const [handle, name] of pending) {
        found.push(name);
        if (name === "setTimeout") clearTimeout(handle);
        else clearInterval(handle);
      }
    });
  }
  findLeftovers.push(() => {
    for (const inspect of report) inspect(details);
  });
}

function watchHistory(view: Window, basePath: string, details: string[], restore: Restore[]): void {
  const { history, location } = view;
  const beforeUrl = location.href;
  const origin = location.origin;
  const root = basePath.replace(/\/$/, "");
  const beforeState: unknown = history.state;
  const pushState = history.pushState;
  const replaceState = history.replaceState;
  restore.push(() => {
    if (location.href !== beforeUrl || history.state !== beforeState) {
      replaceState.call(history, beforeState, "", beforeUrl);
    }
  });
  for (const [name, navigate] of [
    ["pushState", pushState],
    ["replaceState", replaceState],
  ] as const) {
    restore.push(
      replaceValue(history, name, function (this: History, ...args: Parameters<typeof navigate>) {
        const previousPath = location.pathname;
        navigate.apply(this, args);
        const { pathname } = location;
        const inside = pathname === root || pathname.startsWith(`${root}/`);
        if (location.origin !== origin || (pathname !== previousPath && !inside)) {
          details.push(`history.${name}() outside ${basePath}: ${pathname}`);
        }
      }),
    );
  }
}
