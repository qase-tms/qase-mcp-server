import { describe, it, expect } from '@jest/globals';
import { removalAnswer } from './deprecation.js';
import { DEPRECATION_META_KEY, type Deprecation } from './registry.js';
import { callRecordStorage, type CallRecord } from './tool-telemetry.js';

const removed: Deprecation = {
  replacedBy: ['qase_suite_create', 'qase_suite_update'],
  hint: (args) =>
    args.id ? `qase_suite_update {"id":${String(args.id)}}` : 'qase_suite_create {}',
};

describe('removalAnswer', () => {
  it('is an error naming the call to make instead', () => {
    const answer = removalAnswer('qase_suite_upsert', removed, { id: 5 });

    expect(answer.isError).toBe(true);
    expect(answer.content).toEqual([
      {
        type: 'text',
        text: 'qase_suite_upsert was removed in 4.0.0 and did nothing. Call instead: qase_suite_update {"id":5}',
      },
    ]);
    expect(answer._meta).toEqual({
      [DEPRECATION_META_KEY]: {
        removed: true,
        replaced_by: ['qase_suite_create', 'qase_suite_update'],
        hint: 'qase_suite_update {"id":5}',
      },
    });
  });

  it('marks the call removed, apart from tool errors', () => {
    const record: CallRecord = { tool: 'qase_suite_upsert' };
    callRecordStorage.run(record, () => removalAnswer('qase_suite_upsert', removed, {}));
    expect(record).toMatchObject({ outcome: 'removed', errorKind: 'tool_removed' });
  });

  it('lets the tool record what still arrives', () => {
    const observe = jest.fn();
    removalAnswer('qase_api', { ...removed, observe }, { path: '/v1/run/DEMO' });
    expect(observe).toHaveBeenCalledWith({ path: '/v1/run/DEMO' });
  });
});
