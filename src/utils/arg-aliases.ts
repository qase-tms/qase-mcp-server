/**
 * Argument names agents use in place of ours, seen in the server logs: qase_get
 * and qase_list called with {type, project_code, id}. An alias only fills a
 * name the call left out, so the real name always wins.
 */

const ALIASES: Record<string, string> = {
  type: 'entity',
  entity_type: 'entity',
  project_code: 'code',
  project: 'code',
};

export function withArgAliases<T extends Record<string, unknown>>(args: T): T {
  let out: Record<string, unknown> | undefined;
  for (const [alias, name] of Object.entries(ALIASES)) {
    const value = args[alias];
    if (typeof value !== 'string' || args[name] !== undefined || out?.[name] !== undefined)
      continue;
    out ??= { ...args };
    out[name] = value;
    delete out[alias];
  }
  return (out as T) ?? args;
}
