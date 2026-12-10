export const GAME_PRODUCT = "game";
export const GAME_AUTH_PREFIX = "/auth/game";

export function isGameAuthPath(path: string): boolean {
  return path === GAME_AUTH_PREFIX || path.startsWith(`${GAME_AUTH_PREFIX}/`);
}
