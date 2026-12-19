import keys from "../../../registry/studio-draft-keys.json" with { type: "json" };
import { storageKey } from "@opendesignai/contracts";

const names = String.raw`
const {scopeKey,guestKey,pendingKey,studioKey,homeKey,hadSessionKey,libraryKey,productsKey} = ${JSON.stringify(keys)};
const conversation = /^motion\.conversation\.draft\.v1:[a-zA-Z0-9_-]{1,128}$/;
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const validTime = time => Number.isFinite(time) && time <= Date.now() && Date.now() - time < 1800000;
const identity = async path => {
  const response = await fetch(path, {cache:'no-store', credentials:'same-origin', redirect:'error',
    signal:AbortSignal.timeout(8000)});
  if (response.status === 401) return null;
  if (!response.ok) throw Error();
  const me = await response.json();
  if (me.authenticated === false) return null;
  if (me.authenticated !== true || me.authMode !== 'oidc' || me.authMethod !== 'session_cookie' ||
      !me.user?.id || !me.activeWorkspaceId || !me.user.appUserId) throw Error();
  return {scope:me.user.id + ':' + me.activeWorkspaceId, account:me.user.appUserId, id:me.user.id};
};
`;

export const collectDrafts =
  names +
  String.raw`
const scope = localStorage.getItem(scopeKey);
const owner = scope ? await identity('/auth/me') : null;
if (scope && owner?.scope !== scope) throw Error();
const payload = {owner, drafts:{}, products:[], incomplete:false};
const read = (area, key) => {
  const raw = area.getItem(key);
  if (!raw) return;
  const parsed = JSON.parse(raw, (_, value) => {
    if (typeof value === 'string' && /^\s*(data|blob):/i.test(value)) {
      payload.incomplete = true;
      return undefined;
    }
    return value;
  });
  return parsed;
};
const guest = read(sessionStorage, guestKey);
if (guest && typeof guest.text === 'string' && validTime(guest.savedAt))
  payload.guest = {text:guest.text, savedAt:guest.savedAt};
const pending = read(sessionStorage, pendingKey);
if (pending && validTime(pending.savedAt) && typeof pending.idempotencyKey === 'string') {
  if (pending.accountId && pending.accountId !== owner?.id) throw Error();
  const {instruction, homeDraftSnapshot, savedAt, idempotencyKey} = pending;
  if (typeof instruction === 'string' || typeof homeDraftSnapshot === 'string')
    payload.pending = {instruction, homeDraftSnapshot, savedAt, idempotencyKey};
  else payload.incomplete = true;
}
if (!owner && sessionStorage.getItem(hadSessionKey) === '1') throw Error();
const studio = read(sessionStorage, studioKey);
if (object(studio)) payload.studio = studio;
const home = localStorage.getItem(homeKey);
if (home && owner) payload.home = home;
else if (home && home !== payload.pending?.homeDraftSnapshot) payload.incomplete = true;
for (let i = 0; i < localStorage.length; i++) {
  const name = localStorage.key(i);
  if (!conversation.test(name)) continue;
  if (owner) payload.drafts[name] = localStorage.getItem(name);
  else payload.incomplete = true;
}
if (!scope || !localStorage.getItem('om.studio.products.imported.v1:' + scope)) {
  const list = read(localStorage, libraryKey) ?? [];
  if (!Array.isArray(list) || list.length > 500 || (!owner && list.length) ||
      list.some(p => !p?.id || !p.name || !Array.isArray(p.images) || p.images.length > 8))
    payload.incomplete = true;
  else payload.products = list;
}
if (localStorage.getItem(scopeKey) !== scope) throw Error();
`;

export const receiveDrafts =
  names +
  String.raw`
const {owner, guest, pending, studio, home, drafts, products} = payload;
let incomplete = payload.incomplete;
const localScope = localStorage.getItem(scopeKey);
if (owner) {
  const verified = await identity('/studio/_api/game/auth/me');
  if (!verified && !resuming && !localScope &&
      localStorage.getItem('om_od_silent_signin_opt_out') !== '1' &&
      localStorage.getItem('${storageKey("shell", "auth.silent-opt-out")}') !== '1') {
    sessionStorage.setItem(deferred, JSON.stringify({secret,time,packet}));
    location.replace('/studio/_api/game/auth/legacy-handoff/start?returnTo=%2Fstudio%2Fdraft-recovery');
    return;
  }
  if (!verified || verified.account !== owner.account || verified.scope !== owner.scope ||
      verified.id !== owner.id || (localScope && localScope !== owner.scope) ||
      localStorage.getItem(scopeKey) !== localScope) throw Error();
}
const store = (area, key, value) => {
  const previous = area.getItem(key);
  if (previous === value) return;
  if (previous !== null) { incomplete = true; return; }
  area.setItem(key, value);
  if (area.getItem(key) !== value) throw Error();
};
if (guest && validTime(guest.savedAt) && !owner)
  store(sessionStorage, guestKey, JSON.stringify({text:guest.text, savedAt:guest.savedAt, returnTo:'/'}));
else if (guest) incomplete = true;
if (owner && products.length) {
  const list = JSON.stringify([{scope:owner.scope, products}]);
  store(localStorage, productsKey, list);
}
if (owner && Object.keys(drafts).length) {
  if (!localScope) store(localStorage, scopeKey, owner.scope);
  for (const [name, value] of Object.entries(drafts)) {
    if (!conversation.test(name) || localStorage.getItem(scopeKey) !== owner.scope) throw Error();
    store(localStorage, name, value);
  }
}
if (studio) {
  if (owner || sessionStorage.getItem('${storageKey("shell", "auth.studio-drafts")}')) incomplete = true;
  else store(sessionStorage, studioKey, JSON.stringify(studio));
}
if (owner && home) {
  store(sessionStorage, '${storageKey("shell", "auth.studio-home-carry")}', JSON.stringify({owner, home, time:Date.now()}));
}
if (pending) {
  if (owner || !validTime(pending.savedAt) ||
      sessionStorage.getItem('${storageKey("shell", "auth.pending-intent")}')) incomplete = true;
  else {
    const draft = {action:'create_brief', returnTo:'/', autoResume:false, accountId:null,
      savedAt:pending.savedAt, idempotencyKey:pending.idempotencyKey,
      instruction:pending.instruction, homeDraftSnapshot:pending.homeDraftSnapshot};
    store(sessionStorage, pendingKey, JSON.stringify(draft));
  }
}
if (incomplete) throw Error();
`;
