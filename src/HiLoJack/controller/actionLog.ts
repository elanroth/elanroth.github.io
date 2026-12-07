// Ordered, convergent replay of the online action log. Pure: no Firebase, no React.
//
// Every client folds the same set of actions through the pure reducer. RTDB
// push keys sort into one global order, but a client sees its OWN writes
// immediately (optimistically) while a remote write with an earlier key may
// arrive a moment later. Applying actions in arrival order would then let two
// clients fold the same actions in different orders and drift apart. This
// class keeps the actions sorted by key and rebuilds from scratch whenever an
// action arrives out of order (or one is removed because the server rejected
// it), so every client ends at the same state for the same set of keys.

import type { Action, GameState } from "../engine/types";
import { reducer } from "../engine/reducer";

export type LogItem = { key: string; action: Action };

export type ApplyStep = {
  key: string;
  action: Action;
  prev: GameState;
  next: GameState;
  version: number; // 1-based position of this action in the sorted log
};

export type ChangeResult = {
  mode: "append" | "rebuild" | "duplicate" | "missing";
  steps: ApplyStep[]; // the steps that were (re)applied, in order
  state: GameState;
  version: number;
};

export class OrderedActionLog {
  private items: LogItem[] = [];
  private states: GameState[] = []; // states[i] = state after items[0..i]

  constructor(private readonly base: GameState) {}

  get state(): GameState {
    return this.states.length ? this.states[this.states.length - 1] : this.base;
  }

  // Number of actions folded so far = the state's version / sequence number.
  get version(): number {
    return this.items.length;
  }

  get lastKey(): string | null {
    return this.items.length ? this.items[this.items.length - 1].key : null;
  }

  keys(): string[] {
    return this.items.map((i) => i.key);
  }

  insert(key: string, action: Action): ChangeResult {
    if (this.items.some((i) => i.key === key)) {
      return { mode: "duplicate", steps: [], state: this.state, version: this.version };
    }
    const last = this.lastKey;
    if (last === null || key > last) {
      const prev = this.state;
      const next = reducer(prev, action);
      this.items.push({ key, action });
      this.states.push(next);
      return {
        mode: "append",
        steps: [{ key, action, prev, next, version: this.items.length }],
        state: next,
        version: this.items.length,
      };
    }
    // Out of order: insert in key order and refold from the insertion point.
    let at = this.items.findIndex((i) => i.key > key);
    if (at < 0) at = this.items.length;
    this.items.splice(at, 0, { key, action });
    return this.refoldFrom(at);
  }

  remove(key: string): ChangeResult {
    const at = this.items.findIndex((i) => i.key === key);
    if (at < 0) return { mode: "missing", steps: [], state: this.state, version: this.version };
    this.items.splice(at, 1);
    return this.refoldFrom(at);
  }

  // Every step from the first action, using the cached states (no refolding).
  allSteps(): ApplyStep[] {
    return this.items.map((it, i) => ({
      key: it.key,
      action: it.action,
      prev: i === 0 ? this.base : this.states[i - 1],
      next: this.states[i],
      version: i + 1,
    }));
  }

  private refoldFrom(at: number): ChangeResult {
    this.states.length = at;
    let s = at === 0 ? this.base : this.states[at - 1];
    const steps: ApplyStep[] = [];
    for (let i = at; i < this.items.length; i++) {
      const { key, action } = this.items[i];
      const next = reducer(s, action);
      steps.push({ key, action, prev: s, next, version: i + 1 });
      this.states.push(next);
      s = next;
    }
    return { mode: "rebuild", steps, state: this.state, version: this.version };
  }
}

// Action keys. Causal ordering: every client folds the log in key order, and push keys
// come from each client's own clock estimate, so a key could sort BEFORE an
// action its sender had already seen (seen in testing: "Start" pressed right
// after the 4th player sat down was ordered before that JOIN and became a
// no-op). So the key must sort after `afterKey`, the last key the sender has
// folded: if the fresh push id doesn't, use afterKey + a random suffix (a
// longer string with the same prefix sorts after it).
export function nextActionKey(pushId: string, afterKey: string | null): string {
  if (!afterKey || pushId > afterKey) return pushId;
  const alphabet = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
  let suffix = "";
  for (let i = 0; i < 6; i++) suffix += alphabet[Math.floor(Math.random() * alphabet.length)];
  return `${afterKey}_${suffix}`;
}

// Short, stable fingerprint of a game state. Clients log it with every applied
// action, so pulling a room's log shows at a glance whether two clients that
// reached the same version also reached the same state.
export function stateHash(state: GameState): string {
  const s = JSON.stringify(state);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}
