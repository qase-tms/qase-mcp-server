/**
 * Hints added to a rejected QQL query. The messages are the ones the Qase API
 * returned for these queries on a live workspace (2026-12-01).
 */

import { describe, it, expect } from '@jest/globals';
import { setTestEnv } from '../../utils/test-helpers.js';

setTestEnv();

const mockSearch = jest.fn();
jest.mock('../../client/index.js', () => ({
  getApiClient: () => ({ search: { search: mockSearch } }),
}));

import './index.js';
import { toolRegistry } from '../../utils/registry.js';
import { qqlErrorHint, QQL_FIELDS } from './hints.js';

const err = (m: string) => `Invalid request: Qase Query error: ${m}`;

describe('qqlErrorHint — unknown field', () => {
  it.each([
    ['run_id', 'runId'],
    ['run.id', 'runId'],
    ['case_id', 'caseId'],
    ['created', 'ended'],
  ])('maps %s on result to %s', (attr, field) => {
    const q = `entity = "result" and project = "DEVX" and ${attr} = 173`;
    const hint = qqlErrorHint(q, err(`unavailable attribute: ${attr} on offset 43`));
    expect(hint).toContain(`\`${field}\``);
    expect(hint).toMatch(/Fields on result: id, caseId, case, runId/);
  });

  it('maps created on run to started / ended', () => {
    const q = 'entity = "run" and project = "DEVX" and created >= now("-7d")';
    expect(qqlErrorHint(q, err('unavailable attribute: created on offset 40'))).toMatch(
      /`started`.*`ended`/,
    );
  });

  it.each(['suite_id', 'suiteId', 'suite.id'])(
    'explains that case has no suite id (%s) and points to qase_list',
    (attr) => {
      const q = `entity = "case" and project = "DEVX" and ${attr} = 5`;
      const hint = qqlErrorHint(q, err(`unavailable attribute: ${attr} on offset 41`))!;
      expect(hint).toMatch(/`suite` matches the suite title/);
      expect(hint).toMatch(/qase_list .*suite_id/);
    },
  );

  it.each(['steps', 'stepsType'])(
    'says %s is not searchable on a case and how to read steps',
    (f) => {
      const q = `entity = "case" and project = "DEVX" and ${f} ~ "login"`;
      const hint = qqlErrorHint(q, err(`unavailable attribute: ${f} on offset 41`));
      expect(hint).toMatch(/title or description/);
      expect(hint).toMatch(/fields: \["steps"\]/);
    },
  );

  it('points a run by suite to results', () => {
    const q = 'entity = "run" and project = "DEVX" and suite_id = 1';
    expect(qqlErrorHint(q, err('unavailable attribute: suite_id on offset 40'))).toMatch(
      /entity = "result".*suite = N/,
    );
  });

  it('says a defect has no suite', () => {
    const q = 'entity = "defect" and project = "DEVX" and suite_id = 1';
    expect(qqlErrorHint(q, err('unavailable attribute: suite_id on offset 43'))).toMatch(
      /defect has no suite/,
    );
  });

  it('still lists the fields when there is no known alias', () => {
    const q = 'entity = "plan" and project = "DEVX" and owner = 1';
    expect(qqlErrorHint(q, err('unavailable attribute: owner on offset 40'))).toMatch(
      /Fields on plan: id, title/,
    );
  });
});

describe('qqlErrorHint — entity QQL does not search', () => {
  it('points suites to qase_list', () => {
    const hint = qqlErrorHint(
      'entity = "suite" and project = "DEVX"',
      err('Unsupported entity type: suite'),
    );
    expect(hint).toMatch(/case, defect, run, result, plan and requirement/);
    expect(hint).toMatch(/qase_list \{entity: "suite"/);
  });
});

describe('qqlErrorHint — invalid value', () => {
  it('says case.suite takes the title when given an id', () => {
    const q = 'entity = "case" and project = "DEVX" and suite = 109';
    const hint = qqlErrorHint(q, err('invalid value: 109 on offset 49'))!;
    expect(hint).toMatch(/`suite` on case matches the title/);
    expect(hint).toMatch(/qase_list .*suite_id/);
  });

  it('finds the field before a list of ids too', () => {
    const q = 'entity = "case" and project = "DEVX" and suite in (1, 2)';
    expect(qqlErrorHint(q, err('invalid value: (1, 2) on offset 50'))).toMatch(
      /`suite` on case matches the title/,
    );
  });

  it('says milestone takes the title', () => {
    const q = 'entity = "case" and project = "DEVX" and milestone = 11';
    expect(qqlErrorHint(q, err('invalid value: 11 on offset 53'))).toMatch(
      /`milestone` on case matches the title/,
    );
  });

  it('lists the accepted values of an enum field when the message has no offset', () => {
    const q = 'entity = "case" and project = "DEVX" and status = "active"';
    expect(qqlErrorHint(q, err('invalid value: active'))).toMatch(
      /"Actual", "Draft", "Deprecated"/,
    );
  });
});

describe('qqlErrorHint — dates, aggregation, size', () => {
  it('tells which units now() takes', () => {
    const q = 'entity = "result" and project = "DEVX" and ended >= now("-1h")';
    const hint = qqlErrorHint(q, err('Invalid relative date format "-1h" on offset 52'))!;
    expect(hint).toMatch(/days, weeks or months/);
    expect(hint).toMatch(/"2026-11-27 06:21:00"/);
  });

  it.each([
    'Non-aggregate SELECT fields require GROUP BY when aggregates are present: title',
    'Non-aggregate SELECT fields must appear in GROUP BY: run',
    'Query is invalid',
  ])('explains GROUP BY for an aggregate query (%s)', (m) => {
    const q = 'SELECT (title, COUNT(id)) entity = "case" and project = "DEVX"';
    expect(qqlErrorHint(q, err(m))).toMatch(/GROUP BY/);
  });

  it('says nothing about GROUP BY for a plain query that is invalid', () => {
    expect(qqlErrorHint('entity = "case" and', err('Query is invalid'))).toBeUndefined();
  });

  const tooComplex = err('Your query is too complex to execute. Try adding filters');

  it('tells how to narrow a query that is too complex', () => {
    const hint = qqlErrorHint('entity = "defect" and status = "open"', tooComplex);
    expect(hint).toMatch(/project = "CODE"/);
  });

  // NSGHTS-339 fixed QQL for result queries (no too complex errors 12-14..12-18),
  // so a result query gets the same advice as any other.
  it('narrows a too complex result query instead of sending it to the result list', () => {
    const hint = qqlErrorHint('entity = "result" and runId = 12 and status = "failed"', tooComplex);
    expect(hint).toMatch(/project = "CODE"/);
    expect(hint).not.toMatch(/qase_list/);
  });

  it('points a bare case code at qase_get', () => {
    expect(qqlErrorHint('ASC-12', err('Query is invalid'))).toMatch(
      /qase_get \{entity: "case", code: "ASC", id: 12\}/,
    );
  });

  it('adds nothing to an error it does not recognise', () => {
    expect(qqlErrorHint('entity = "case"', 'Authentication failed: 401')).toBeUndefined();
  });
});

describe('qql_search — a rejected query carries the hint', () => {
  it('adds the hint to the error the agent sees', async () => {
    mockSearch.mockImplementation(() => {
      const error: any = new Error('Request failed with status code 400');
      error.isAxiosError = true;
      error.response = {
        status: 400,
        data: { errorMessage: 'Qase Query error: unavailable attribute: run_id on offset 43' },
      };
      return Promise.reject(error);
    });
    const error = await toolRegistry.getHandler('qql_search')!({
      query: 'entity = "result" and project = "DEVX" and run_id = 173',
    }).catch((e: { toUserMessage(): string }) => e);
    // The agent reads toUserMessage(): the API's message, then the hint.
    expect(error.toUserMessage()).toMatch(/run_id on offset 43\s+Suggestion: Use `runId`/);
  });
});

describe('QQL_FIELDS', () => {
  it('names the same fields as qql_help, entity by entity', async () => {
    const { content } = (await toolRegistry.getHandler('qql_help')!({ topic: 'entities' })) as {
      content: Record<string, string>;
    };
    for (const [entity, fields] of Object.entries(QQL_FIELDS)) {
      const listed = /Fields: ([^.]+?)(?:, plus|\.)/
        .exec(content[entity])![1]
        .split(', ')
        .map((f) => f.trim());
      expect(fields).toEqual(listed);
    }
  });
});

describe('qqlErrorHint — 3.5.6 additions', () => {
  it('names the date-time form QQL accepts', () => {
    const hint = qqlErrorHint(
      'entity = "result" and ended >= now("-6h")',
      err('Invalid relative date format "-6h" on offset 33'),
    );
    expect(hint).toContain('"2026-11-27 06:21:00"');
    expect(hint).not.toContain('T06');
  });

  it('asks for the entity when a field is unknown because the entity is missing', () => {
    const hint = qqlErrorHint(
      'project = "P" and runId = 3',
      err('unavailable attribute: runId on offset 18'),
    );
    expect(hint).toContain('entity = "result"');
  });

  it('points an aggregate on id to COUNT', () => {
    const hint = qqlErrorHint(
      'SELECT (COUNT(id), SUM(id)) entity = "case" and project = "P"',
      err('Aggregate function SUM is not supported for attribute id'),
    );
    expect(hint).toContain('COUNT(id)');
  });
});
