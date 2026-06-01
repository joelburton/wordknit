// The player's name + color, used in chat and (later) peer selection.
//
//   - When authed, the name defaults to the account handle. A future
//     "rename in chat" affordance can override via localStorage.
//   - When anon, the name is a persisted `Rando<NN>` per browser.
//   - The color is persisted per browser regardless of who's logged in
//     (it's a presence affordance for the *device*, not the *user*).

import type { PublicUser } from "@connections/shared";

const PALETTE = [
  "#e11d48", // rose-600
  "#0ea5e9", // sky-500
  "#16a34a", // green-600
  "#a855f7", // purple-500
  "#f97316", // orange-500
  "#0d9488", // teal-600
] as const;

const ANON_NAME_KEY = "connections.anonName";
const COLOR_KEY = "connections.chatColor";

export type Identity = { name: string; color: string };

function getOrCreate(key: string, gen: () => string): string {
  let v = localStorage.getItem(key);
  if (v) return v;
  v = gen();
  localStorage.setItem(key, v);
  return v;
}

/** Identity for the current player, anon or authed. */
export function identityForUser(user: PublicUser | null): Identity {
  const color = getOrCreate(COLOR_KEY, () => PALETTE[Math.floor(Math.random() * PALETTE.length)]!);
  if (user) return { name: user.handle, color };
  const name = getOrCreate(ANON_NAME_KEY, () => `Rando${Math.floor(Math.random() * 90 + 10)}`);
  return { name, color };
}

export { PALETTE };
