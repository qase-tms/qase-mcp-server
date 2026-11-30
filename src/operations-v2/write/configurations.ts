import { z } from 'zod';
import { getApiClient } from '../../client/index.js';
import { toolRegistry } from '../../utils/registry.js';
import { toResultAsync, createToolError } from '../../utils/errors.js';
import { ProjectCodeSchema } from '../../utils/validation.js';

const CONTEXT = 'configuration operation';

const GroupSchema = z.object({
  code: ProjectCodeSchema,
  title: z.string().min(1).max(255).describe('Group title, e.g. "Browser"'),
});

const ConfigurationSchema = z.object({
  code: ProjectCodeSchema,
  group_id: z.number().int().positive().describe('Group to add it to'),
  title: z.string().min(1).max(255).describe('Configuration title, e.g. "Chrome"'),
});

const fail = (e: string): never => {
  throw createToolError(e, CONTEXT);
};

async function createGroup(args: z.infer<typeof GroupSchema>) {
  const result = await toResultAsync(
    getApiClient().configurations.createConfigurationGroup(args.code, { title: args.title }),
  );
  return result.match((r) => r.data.result, fail);
}

async function createConfiguration(args: z.infer<typeof ConfigurationSchema>) {
  const { code, ...body } = args;
  const result = await toResultAsync(getApiClient().configurations.createConfiguration(code, body));
  return result.match((r) => r.data.result, fail);
}

toolRegistry.register({
  name: 'qase_configuration_group_create',
  title: 'Create configuration group',
  description:
    'Create a configuration group in a project — a dimension runs vary over, such as Browser or OS. Add its values with qase_configuration_create. List existing ones with qase_list {entity: "configuration"}. Cost: one API call, about 0.4s.',
  help:
    'Create a configuration group: a dimension that test runs vary over, such as Browser or OS. ' +
    'A group holds configurations — Chrome, Firefox — added with qase_configuration_create using ' +
    'the group ID returned here. List existing groups and their configurations with qase_list ' +
    '(entity "configuration") before creating a duplicate. The API has no update or delete for ' +
    'configurations; those are done in the Qase UI. Cost: one API call, about 0.4s.',
  schema: GroupSchema,
  handler: createGroup,
  effect: 'create',
});

toolRegistry.register({
  name: 'qase_configuration_create',
  title: 'Create configuration',
  description:
    'Add a configuration — one value such as Chrome — to a configuration group in a project. Create the group with qase_configuration_group_create; list existing ones with qase_list {entity: "configuration"}. Cost: one API call, about 0.4s.',
  help:
    'Add a configuration — one value, such as Chrome — to an existing configuration group, by ' +
    'group ID. Create the group first with qase_configuration_group_create. List existing groups ' +
    'and configurations with qase_list (entity "configuration"), which returns them flattened ' +
    'with their group. The API has no update or delete for configurations; those are done in the ' +
    'Qase UI. Cost: one API call, about 0.4s.',
  schema: ConfigurationSchema,
  handler: createConfiguration,
  effect: 'create',
});
