import { describe, it, expect } from '@jest/globals';
import { deprecationNotice, withDeprecation } from './deprecation.js';
import { DEPRECATION_META_KEY, type Deprecation } from './registry.js';

const dep: Deprecation = {
  replacedBy: ['qase_suite_create', 'qase_suite_update'],
  hint: (args) =>
    args.id ? `qase_suite_update {"id":${String(args.id)}}` : 'qase_suite_create {}',
};

describe('deprecationNotice', () => {
  it('names the tool, the removal and the call to make instead', () => {
    expect(deprecationNotice('qase_suite_upsert', dep, { id: 5 })).toBe(
      'qase_suite_upsert is deprecated and stops working in 4.0.0. Next time call: qase_suite_update {"id":5}',
    );
  });
});

describe('withDeprecation', () => {
  it('appends the notice as the last block and keeps structured content as it was', () => {
    const structuredContent = { id: 5, success: true };
    const result = withDeprecation(
      { content: [{ type: 'text' as const, text: '{"id":5}' }], structuredContent },
      'qase_suite_upsert',
      dep,
      { id: 5 },
    );

    expect(result.content).toHaveLength(2);
    expect(result.content[1]).toEqual({
      type: 'text',
      text: 'qase_suite_upsert is deprecated and stops working in 4.0.0. Next time call: qase_suite_update {"id":5}',
    });
    expect(result.structuredContent).toBe(structuredContent);
    expect(result._meta).toEqual({
      [DEPRECATION_META_KEY]: {
        replaced_by: ['qase_suite_create', 'qase_suite_update'],
        hint: 'qase_suite_update {"id":5}',
      },
    });
  });
});
