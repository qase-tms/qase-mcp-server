import type { Deprecation } from '../../utils/registry.js';

/**
 * How a deprecated upsert names its replacement: the update tool when the call
 * carried an identity, the create tool otherwise — with the arguments to reuse.
 */
export function upsertDeprecation(entity: string, key: 'id' | 'hash' = 'id'): Deprecation {
  const create = `qase_${entity}_create`;
  const update = `qase_${entity}_update`;
  return {
    replacedBy: [create, update],
    hint: (args) => {
      if (!args[key]) {
        const { [key]: _none, ...rest } = args;
        return `${create} ${JSON.stringify(rest)}`;
      }
      const identity = {
        ...(args.code !== undefined && { code: args.code }),
        [key]: args[key],
      };
      const fields = Object.keys(args).filter(
        (k) => k !== 'code' && k !== key && args[k] !== undefined,
      );
      const named = fields.length ? ` (${fields.join(', ')})` : '';
      return `${update} ${JSON.stringify(identity)} with the fields to change${named}`;
    },
  };
}
