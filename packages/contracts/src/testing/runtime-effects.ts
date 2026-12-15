interface RuntimeEffects {
  storage: string[];
  listeners: string[];
  sharedTextInput: boolean;
  timers: string[];
  history: string[];
  customElements: string[];
}

interface RuntimeWatcher {
  captureMounted(): void;
  finish(): RuntimeEffects;
}

type Restore = () => void;

export function watchRuntimeEffects(doc: Document, basePath: string): RuntimeWatcher | undefined {
  const view = doc.defaultView;
  if (!view) return undefined;

  const effects: RuntimeEffects = {
    storage: [],
    listeners: [],
    sharedTextInput: false,
    timers: [],
    history: [],
    customElements: [],
  };
  const restore: Restore[] = [];
  const findLeftovers: Restore[] = [];
  const globals = globalThis.document === doc ? globalThis : undefined;
  let storages: Restore[];

  try {
    storages = watchStorage(view, effects.storage, restore, findLeftovers);
    watchListeners(view, "window", globals, effects, restore, findLeftovers);
    watchListeners(doc, "document", undefined, effects, restore, findLeftovers);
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
  view: Window & typeof globalThis,
  details: string[],
  restore: Restore[],
  findLeftovers: Restore[],
): Restore[] {
  const targets = new Map<Storage, (operation: string) => void>();
  const capture: Restore[] = [];
  for (const name of ["localStorage", "sessionStorage"] as const) {
    let storage: Storage;
    try {
      storage = view[name];
    } catch {
      continue;
    }
    if (!storage) continue;

    const before = storageEntries(storage);
    const removeItem = storage.removeItem.bind(storage);
    const setItem = storage.setItem.bind(storage);
    const record = (operation: string): void => {
      const detail = `${name}.${operation}`;
      if (!details.includes(detail)) details.push(detail);
    };
    targets.set(storage, record);

    let observedChange = false;
    capture.push(() => {
      observedChange ||= !sameStorage(before, storageEntries(storage));
    });
    findLeftovers.push(() => {
      const after = storageEntries(storage);
      if (!sameStorage(before, after)) {
        for (const key of after.keys()) if (!before.has(key)) removeItem(key);
        for (const [key, value] of before) if (after.get(key) !== value) setItem(key, value);
      }
      if (observedChange && !details.some((detail) => detail.startsWith(`${name}.`)))
        record("contents changed");
    });
  }
  if (targets.size === 0) return capture;

  const prototype = view.Storage.prototype;
  for (const method of ["setItem", "removeItem", "clear"] as const) {
    const original = prototype[method];
    const wrap = (call: typeof original) =>
      function (this: Storage, ...args: string[]) {
        Reflect.apply(call, this, args);
        targets.get(this)?.(`${method}()`);
      };

    for (const storage of targets.keys()) {
      const bound = storage[method];
      if (bound === original) continue;
      // happy-dom binds methods on each instance and hides their own descriptors.
      const descriptor = Object.getOwnPropertyDescriptor(storage, method) ?? {
        ...Object.getOwnPropertyDescriptor(prototype, method),
        value: bound,
      };
      Object.defineProperty(storage, method, { ...descriptor, value: wrap(bound) });
      restore.push(() => Object.defineProperty(storage, method, descriptor));
    }
    restore.push(replaceValue(prototype, method, wrap(original)));
  }
  return capture;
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
  dispatch: Listener;
}

function captureFlag(options: ListenerOptions): boolean {
  return typeof options === "boolean" ? options : (options?.capture ?? false);
}

const editorListeners = new WeakMap<EventTarget, Registration | null>();

function watchListeners(
  target: EventTarget,
  label: "window" | "document",
  globals: typeof globalThis | undefined,
  effects: RuntimeEffects,
  restore: Restore[],
  findLeftovers: Restore[],
): void {
  const firstMount = label === "window" && !editorListeners.has(target);
  if (firstMount) editorListeners.set(target, null);
  const textInputs: Registration[] = [];
  const sharedEditorListener = (type: string, listener: Listener, capture: boolean) => {
    const shared = editorListeners.get(target);
    return (
      type === "textInput" && capture && shared?.listener === listener && !shared.signal?.aborted
    );
  };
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
    if (sharedEditorListener(type, listener, capture)) {
      // Preserve native deduplication when an editor registers the same callback on each mount.
      add.call(target, type, listener, options);
      return;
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
      dispatch(event: Event) {
        if (flags?.once) registrations.delete(registration);
        if (typeof listener === "function") listener.call(target, event);
        else listener.handleEvent(event);
      },
    };
    if (firstMount && type === "textInput" && capture && !flags?.once) {
      registration.dispatch = listener;
      textInputs.push(registration);
    }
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
    if (sharedEditorListener(type, listener, capture)) editorListeners.set(target, null);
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
    const activeTextInputs = textInputs.filter(
      (entry) => registrations.has(entry) && !entry.signal?.aborted,
    );
    for (const registration of registrations) {
      const { type, capture, signal, dispatch } = registration;
      if (activeTextInputs.length === 1 && activeTextInputs[0] === registration) {
        editorListeners.set(target, registration);
        effects.sharedTextInput = true;
        continue;
      }
      if (!signal?.aborted)
        effects.listeners.push(`${label}: ${type}${capture ? " (capture)" : ""}`);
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
  const pending = new Map<
    TimerHandle,
    { name: "setTimeout" | "setInterval"; clear: TimerHost["clearTimeout"] }
  >();
  for (const target of targets) {
    const timers = target as unknown as TimerHost;
    const clearTimeout = timers.clearTimeout.bind(timers);
    const clearInterval = timers.clearInterval.bind(timers);

    for (const [name, clear] of [
      ["setTimeout", clearTimeout],
      ["setInterval", clearInterval],
    ] as const) {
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
            pending.set(handle, { name, clear });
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
          const timer = handle === undefined ? undefined : pending.get(handle);
          (timer?.clear ?? clear)(handle);
          if (handle !== undefined) pending.delete(handle);
        }),
      );
    }
  }
  findLeftovers.push(() => {
    for (const [handle, { name, clear }] of pending) {
      details.push(name);
      clear(handle);
    }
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
