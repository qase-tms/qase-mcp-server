/**
 * Tools removed in 4.1.0 that agents still ask for by name, from instructions
 * or a tool list cached before the removal. Same table as docs/tools.md.
 */

const UPSERTED = [
  'case',
  'defect',
  'run',
  'suite',
  'milestone',
  'plan',
  'shared_step',
  'environment',
  'custom_field',
];

const REPLACEMENTS: Record<string, string> = {
  ...Object.fromEntries(
    UPSERTED.map((e) => [
      `qase_${e}_upsert`,
      `qase_${e}_create to add one, qase_${e}_update to change one`,
    ]),
  ),
  qase_review_list: 'qase_list with entity: "review" (same filters)',
  qase_api:
    'the dedicated tool for the endpoint: qase_list or qase_get to read, qql_search to filter, ' +
    'a _create, _update or _delete tool to write (qase_discover_tools finds it)',
};

/** "qase_case_upsert was removed in 4.1.0: use …", or undefined for any other name. */
export function removedToolNote(name: string): string | undefined {
  const use = REPLACEMENTS[name];
  return use ? `${name} was removed in 4.1.0: use ${use}.` : undefined;
}
