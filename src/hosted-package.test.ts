import { describe, it, expect } from '@jest/globals';
import { readFileSync } from 'node:fs';

const read = (path: string) => JSON.parse(readFileSync(path, 'utf8'));

describe('hosted/package.json', () => {
  const root = read('package.json');
  const hosted = read('hosted/package.json');

  it('pins the same ranges as the root dev and peer dependencies', () => {
    for (const [name, range] of Object.entries(hosted.dependencies)) {
      expect(root.devDependencies[name]).toBe(range);
      expect(root.peerDependencies[name]).toBe(range);
    }
  });

  it('covers every optional peer', () => {
    expect(Object.keys(hosted.dependencies).sort()).toEqual(
      Object.keys(root.peerDependencies).sort(),
    );
  });
});
