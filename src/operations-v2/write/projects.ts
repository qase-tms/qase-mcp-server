import { z } from 'zod';
import { getApiClient } from '../../client/index.js';
import { toolRegistry } from '../../utils/registry.js';
import { toResultAsync, createToolError } from '../../utils/errors.js';
import { ProjectCodeSchema } from '../../utils/validation.js';

/**
 * A new code follows Qase's create rule, which is stricter than the codes that
 * already exist: letters and digits only, no underscore, and Qase saves it in
 * upper case. Every other tool takes ProjectCodeSchema, so an existing project
 * whose code an older path or a later edit made different stays reachable.
 */
const NewProjectCodeSchema = z
  .string()
  .min(2, 'Project code must be at least 2 characters')
  .max(10, 'Project code must be at most 10 characters')
  .regex(/^[A-Za-z0-9]+$/, 'A new project code must contain only letters and digits')
  .describe(
    'Project code — unique per workspace, 2 to 10 letters or digits; Qase saves it in upper case',
  );

const CreateSchema = z
  .object({
    title: z.string().min(1).max(255).describe('Project title'),
    code: NewProjectCodeSchema,
    description: z.string().optional().describe('Free-form description of the project'),
    access: z
      .enum(['all', 'group', 'none'])
      .optional()
      .describe('Who can access the project: everyone, a team group, or nobody but the owner'),
    group: z.string().optional().describe('Team group hash — required when access is "group"'),
    settings: z.record(z.string(), z.any()).optional().describe('Additional project settings'),
  })
  .refine((v) => v.access !== 'group' || !!v.group, {
    message: 'A group hash is required when access is "group"',
    path: ['group'],
  });

const DeleteSchema = z.object({
  code: ProjectCodeSchema,
});

async function create(rawArgs: unknown) {
  // Tool handlers get raw MCP arguments, and the group-hash rule is a refinement
  // no JSON Schema can express — validate here so a bad call reads clearly.
  const parsed = CreateSchema.safeParse(rawArgs);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || 'arguments'}: ${issue.message}`)
      .join('; ');
    throw createToolError(`Invalid arguments — ${details}`, 'project operation');
  }

  const client = getApiClient();
  const result = await toResultAsync(client.projects.createProject(parsed.data as never));
  return result.match(
    (r) => r.data.result,
    (e) => {
      throw createToolError(e, 'project operation');
    },
  );
}

async function del(args: z.infer<typeof DeleteSchema>) {
  const client = getApiClient();
  const result = await toResultAsync(client.projects.deleteProject(args.code));
  return result.match(
    () => ({ success: true, code: args.code }),
    (e) => {
      throw createToolError(e, 'project operation');
    },
  );
}

toolRegistry.register({
  name: 'qase_project_create',
  title: 'Create project',
  description:
    'Create a project. The code must be unique in the workspace, and there is no update endpoint afterwards — title and code cannot be changed through the API, so choose them deliberately. Read an existing project with qase_project_context. Cost: one API call, about 1.5s.',
  help:
    'Create a new project. The code is what every other tool takes as `code`: 2 to 10 letters ' +
    'or digits, unique in the workspace. Qase refuses an underscore or any other symbol, and ' +
    'saves the code in upper case: "Rel24" becomes "REL24", so use the code the call returns. ' +
    'A date or counter suffix is fine — "RELEASE24" and "SMOKE01" are both valid. ' +
    'Optional: description, access level ("all", "group" with a group hash, or "none"), and ' +
    'settings. There is no update endpoint for a project: the title, code and access cannot be ' +
    'changed through the API afterwards, so choose them deliberately. Read an existing project ' +
    'with qase_project_context. Cost: one API call, about 1.5s — slower than most writes, since ' +
    "the workspace provisions the project's defaults.",
  schema: CreateSchema,
  handler: create,
  effect: 'create',
});

toolRegistry.register({
  name: 'qase_project_delete',
  title: 'Delete project',
  description:
    'Delete an entire project by code — every case, suite, run, result, defect and milestone in it, with no trash to recover from; this cannot be undone. The most destructive call in the API; confirm the code with qase_project_context first. Asks the user for confirmation and does not proceed without it. Cost: one API call, about 0.5s.',
  help:
    'Delete an entire project by its code. This removes every test case, suite, run, result, ' +
    'defect and milestone it holds, and cannot be undone — it is the most destructive call in the ' +
    'API, and there is no export or trash to recover from. Confirm the code names the project you ' +
    'actually mean: codes are short and easy to confuse, and qase_project_context will show you ' +
    'what is inside before you commit. There is no update endpoint, so deleting is not a way to ' +
    'rename or reconfigure a project. Deletion asks the user for confirmation and does not ' +
    'proceed without it. Cost: one API call, about 0.5s, and the workspace removes the contents ' +
    'asynchronously afterwards.',
  schema: DeleteSchema,
  handler: del,
  effect: 'delete',
  confirmation: 'strict',
});

const AccessSchema = z.object({
  code: ProjectCodeSchema,
  member_id: z.number().int().positive().describe('User ID, from qase_list {entity: "user"}'),
});

function access(grant: boolean) {
  return async (args: z.infer<typeof AccessSchema>) => {
    const projects = getApiClient().projects;
    const body = { member_id: args.member_id };
    const result = await toResultAsync(
      grant
        ? projects.grantAccessToProject(args.code, body)
        : projects.revokeAccessToProject(args.code, body),
    );
    return result.match(
      () => ({ success: true, code: args.code, member_id: args.member_id, access: grant }),
      (e) => {
        throw createToolError(e, 'project access');
      },
    );
  };
}

toolRegistry.register({
  name: 'qase_project_access_grant',
  title: 'Grant project access',
  description:
    'Give a workspace user access to a project, by project code and user ID. Find the user with qase_list {entity: "user"}. Asks the user for confirmation and does not proceed without it. Undo with qase_project_access_revoke. Cost: one API call, about 0.4s.',
  help:
    'Give a workspace user access to a project. The user is addressed by user ID — not author ' +
    'UUID — which qase_list with entity "user" returns. Granting access a user already has is ' +
    'harmless. Each grant asks the user for confirmation and does not proceed without it; a ' +
    'client that cannot show a confirmation prompt cannot grant access. Undo with ' +
    'qase_project_access_revoke. Cost: one API call, about 0.4s.',
  schema: AccessSchema,
  handler: access(true),
  effect: 'create',
  // A grant opens the project to someone new, so a person says yes to each one.
  confirmation: 'strict',
  confirmationWording: {
    kind: 'access change',
    consequence:
      'This lets the user open everything in the project: cases, runs, results and defects.',
    notDone: 'No access was granted.',
    byHand: 'grant it in the Qase UI',
  },
});

toolRegistry.register({
  name: 'qase_project_access_revoke',
  title: 'Revoke project access',
  description:
    "Take a user's access to a project away, by project code and user ID. Their records in the project stay. It can be given back with qase_project_access_grant. Cost: one API call, about 0.4s.",
  help:
    "Take a workspace user's access to a project away. The user is addressed by user ID, which " +
    'qase_list with entity "user" returns. Cases, results and defects they created stay in the ' +
    'project; they just cannot open it. Access can be given back with qase_project_access_grant. ' +
    'Cost: one API call, about 0.4s.',
  schema: AccessSchema,
  handler: access(false),
  effect: 'update',
});
