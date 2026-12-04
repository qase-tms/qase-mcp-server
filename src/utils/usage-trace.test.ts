/**
 * The usage trace links one caller's tool calls within a UTC day, so a day's
 * sequence of calls can be read back from the logs, and never across days.
 */

import { describe, it, expect } from '@jest/globals';
import { argumentKeys, createUsageTrace } from './usage-trace.js';

const KEY = 'k'.repeat(64);
const DAY = new Date('2026-12-04T10:00:00Z');

describe('usage trace id', () => {
  const trace = createUsageTrace(KEY);

  it('is the same for one caller within a day', () => {
    expect(trace('digest-a', DAY)).toBe(trace('digest-a', new Date('2026-12-04T23:59:59Z')));
  });

  it('changes at midnight UTC', () => {
    expect(trace('digest-a', DAY)).not.toBe(trace('digest-a', new Date('2026-12-05T00:00:01Z')));
  });

  it('differs between callers and between keys', () => {
    expect(trace('digest-a', DAY)).not.toBe(trace('digest-b', DAY));
    expect(createUsageTrace('x'.repeat(64))('digest-a', DAY)).not.toBe(trace('digest-a', DAY));
  });

  it('is 12 hex characters and does not contain the digest', () => {
    const id = trace('0123456789abcdef', DAY);
    expect(id).toMatch(/^[0-9a-f]{12}$/);
    expect('0123456789abcdef').not.toContain(id);
  });
});

describe('argumentKeys', () => {
  it('lists the argument names, sorted, without values', () => {
    expect(argumentKeys({ query: 'secret', limit: 5, code: 'P' })).toEqual([
      'code',
      'limit',
      'query',
    ]);
  });

  it('drops names that are not plain identifiers and caps the list', () => {
    const many = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`k${i}`, 1]));
    expect(argumentKeys({ 'a b': 1, 'x"y': 2, ok: 3 })).toEqual(['ok']);
    expect(argumentKeys(many)).toHaveLength(20);
    expect(argumentKeys(undefined)).toEqual([]);
  });
});
