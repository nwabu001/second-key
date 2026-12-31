import { AsyncLocalStorage } from 'node:async_hooks';

// The two-phone practice page shows which Vibed calls each step makes. This
// remembers the last few per practice group, with ids cut short.

export interface Call {
  at: number;
  what: string;
  status: number;
  ms: number;
}

const inside = new AsyncLocalStorage<string>();
const calls = new Map<string, Call[]>();

export const forGroup = <T>(groupId: string, work: () => Promise<T>) => inside.run(groupId, work);

export function noteCall(what: string, status: number, ms: number) {
  const id = inside.getStore();
  if (!id) return;
  const list = calls.get(id) ?? [];
  list.push({ at: Date.now(), what: what.replace(/\/(pp_|card_|pay_|[0-9a-f]{6})[^/?]*/g, (whole) => `${whole.slice(0, 7)}…`), status, ms });
  calls.set(id, list.slice(-24));
  if (calls.size > 500) calls.delete(calls.keys().next().value!);
}

export const callsOf = (groupId: string) => calls.get(groupId) ?? [];
