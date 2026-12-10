export const HASHED_ASSET = /^\/assets\/(?![^/]*\.[mM][aA][pP]$)[^/]+-[\w-]{8}\.[^/]+$/;
export const IMMUTABLE_ASSET_CACHE = "public, max-age=31536000, immutable";
export const SHELL_ASSET_PATH = /^\/assets(?:\/|$)/i;
export const LEGACY_ASSETS_PAGE = /^\/assets(?:\/[a-z0-9_~-]+)?\/?$/i;
