// Phase 1: no auth, so the player identity is always a persisted
// Rando<NN> with a color from a fixed palette. When auth lands the
// authed handle takes over as the default (the localStorage rename
// still wins so a user can be "DrAnagram" in chat for one puzzle).

const PALETTE = [
  "#e11d48", // rose-600
  "#0ea5e9", // sky-500
  "#16a34a", // green-600
  "#a855f7", // purple-500
  "#f97316", // orange-500
  "#0d9488", // teal-600
] as const;

const NAME_KEY = "connections.chatName";
const COLOR_KEY = "connections.chatColor";

export type Identity = { name: string; color: string };

export function loadIdentity(): Identity {
  let name = localStorage.getItem(NAME_KEY);
  if (!name) {
    name = `Rando${Math.floor(Math.random() * 90 + 10)}`;
    localStorage.setItem(NAME_KEY, name);
  }
  let color = localStorage.getItem(COLOR_KEY);
  if (!color) {
    color = PALETTE[Math.floor(Math.random() * PALETTE.length)]!;
    localStorage.setItem(COLOR_KEY, color);
  }
  return { name, color };
}

export function saveIdentity(id: Identity): void {
  localStorage.setItem(NAME_KEY, id.name);
  localStorage.setItem(COLOR_KEY, id.color);
}

export { PALETTE };
