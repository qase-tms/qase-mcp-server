# Contributing to Qase MCP Server

First off, thank you for considering contributing to the Qase MCP Server! It's people like you that make this tool better for everyone.

## Code of Conduct

This project and everyone participating in it is governed by our commitment to providing a welcoming and inclusive environment. We expect all contributors to:

- Be respectful and considerate
- Welcome newcomers and help them get started
- Focus on what is best for the community
- Show empathy towards other community members

## How Can I Contribute?

### Reporting Bugs

Before creating bug reports, please check the existing issues to avoid duplicates. When creating a bug report, include:

- **Clear title and description**
- **Steps to reproduce** the issue
- **Expected behavior** vs **actual behavior**
- **Environment details** (OS, Node.js version, MCP client)
- **Error messages** or logs if applicable
- **Code samples** or test cases if relevant

### Suggesting Enhancements

Enhancement suggestions are tracked as GitHub issues. When creating an enhancement suggestion, include:

- **Clear title and description**
- **Use case** - explain why this would be useful
- **Possible implementation** if you have ideas
- **Examples** of how it would be used

### Pull Requests

1. **Fork the repository** and create your branch from `main`
2. **Make your changes** following our coding standards
3. **Add tests** for any new functionality
4. **Update documentation** if needed
5. **Ensure all tests pass** and coverage remains above 70%
6. **Run the linter** and fix any issues
7. **Submit your pull request**

## Development Setup

### Prerequisites

- Node.js 20 or higher (with the npm it ships)
- Git
- Qase account with API token

### Getting Started

```bash
# Clone your fork
git clone https://github.com/YOUR_USERNAME/qase-mcp-server.git
cd qase-mcp-server

# Install dependencies
npm install

# Set up environment variables
cp .env.example .env
# Edit .env and add your QASE_API_TOKEN

# Build the project
npm run build

# Run tests
npm test
```

### Environment Variables

For local development, set variables in `.env` (copied from `.env.example` above) or in your shell:

```bash
# Required: Your Qase API token
QASE_API_TOKEN=your_api_token_here

# Optional: Custom API domain for enterprise customers
QASE_API_DOMAIN=api.qase.io

# Optional: Scheme used to reach that domain — http or https (default: https)
QASE_API_PROTOCOL=https
```

Get your API token from: https://app.qase.io/user/api/token

What each one does: [Advanced settings in the self-run guide](docs/self-run.md#advanced-settings). Variables for network transports and multiple replicas: [docs/hosting.md](docs/hosting.md).

### Running your local build in an MCP client

To try your changes from a real client, point it at the build output instead of the published package. For Claude Desktop:

```json
{
  "mcpServers": {
    "qase": {
      "command": "node",
      "args": ["/absolute/path/to/qase-mcp-server/build/index.js"],
      "env": {
        "QASE_API_TOKEN": "your_api_token_here"
      }
    }
  }
}
```

Other clients take the same `node` command and path; see [docs/self-run.md](docs/self-run.md#pick-your-tool) for where each client keeps its configuration. Rebuild with `npm run build` (or keep `npm run watch` running) and restart the client to pick up changes.

To run the server over HTTP instead (`npm run start:http`, custom `--port` and `--host`), see [docs/hosting.md](docs/hosting.md#transports). `npm run start:sse` still works, but the SSE transport is deprecated and will be removed in a future release; use `start:http` for new work.

### Development Workflow

1. **Create a feature branch**
   ```bash
   git checkout -b feature/your-feature-name
   ```

2. **Make your changes**
   - Write clean, documented code
   - Follow existing patterns and conventions
   - Add unit tests for new functionality

3. **Test your changes**
   ```bash
   # Run tests
   npm test

   # Check coverage
   npm run test:coverage

   # Run linter
   npm run lint

   # Build to verify no errors
   npm run build
   ```

4. **Commit your changes**

   The pre-commit hook checks that the versions in `package.json` and
   `server.json` match, lints the staged files and runs `npm test`.

   ```bash
   git add .
   git commit -m "feat: add amazing feature"
   ```

   Follow [Conventional Commits](https://www.conventionalcommits.org/):
   - `feat:` - New feature
   - `fix:` - Bug fix
   - `docs:` - Documentation changes
   - `test:` - Test changes
   - `refactor:` - Code refactoring
   - `chore:` - Maintenance tasks

   A user-visible `fix:` or `feat:` bumps the version in the same change: set
   it in `package.json`, `package-lock.json` and both `version` fields in
   `server.json`, add an entry to `CHANGELOG.md`, and name the version at the
   end of the subject, e.g. `fix: accept mixed-case project codes (4.2.1)`.
   `docs:`, `test:`, `refactor:` and `chore:` changes leave the version alone.

5. **Push and create a pull request**
   ```bash
   git push origin feature/your-feature-name
   ```

## Coding Standards

### TypeScript Style

- Use TypeScript strict mode
- Avoid `any` type unless absolutely necessary (document with comment)
- Use descriptive variable and function names
- Keep functions small and focused
- Document complex logic with comments

### File Organization

```
src/
  operations-v2/        # Tools
    read/               # qase_get, qase_list, qase_project_context
    write/              # create/update/delete tools, one file per entity
    composites/         # qase_ci_report, qase_regression_run, qase_triage_defect
    qql/                # qql_search, qql_help, query autocorrect and hints
    meta/               # qase_discover_tools, qase_tool_help
    index.ts            # imports every tool module
  utils/                # registry, validation schemas, errors
  client/               # Qase API client
  auth/ http/ transports/ cache/ prompts/ types/
  server.ts             # MCP server setup
  server-instructions.ts
  index.ts              # CLI entry point
```

### Adding New Tools

1. **Add the tool to a module** in `src/operations-v2/` — usually `write/<entity>.ts`.
   Import a new module in `src/operations-v2/index.ts`.
2. **Define a Zod schema**, reusing `ProjectCodeSchema` and `IdSchema` from
   `src/utils/validation.ts`.
3. **Implement the handler**: wrap the API call in `toResultAsync` and throw
   `createToolError` on failure.
4. **Register the tool** with `toolRegistry.register`:
   - `name`: `qase_<entity>_<verb>`
   - `description`: short, and ending with what the call costs
     (`Cost: one API call, about 0.5s.`). `src/operations-v2/descriptions.test.ts`
     enforces the cost line and the length range.
   - `help`: the long documentation, read on demand through `qase_tool_help`
   - `effect`: `read`, `create`, `update`, `upsert` or `delete` — it sets the
     MCP tool annotations
5. **Add unit tests** in a `*.test.ts` file next to the module.
6. **Update `docs/tools.md`** with the tool.

Example, from `src/operations-v2/write/suites.ts`:

```typescript
import { z } from 'zod';
import { getApiClient } from '../../client/index.js';
import { toolRegistry } from '../../utils/registry.js';
import { toResultAsync, createToolError } from '../../utils/errors.js';
import { ProjectCodeSchema } from '../../utils/validation.js';

const CreateSchema = z.object({
  code: ProjectCodeSchema,
  title: z.string().min(1).max(255).describe('Suite title'),
  parent_id: z.number().int().positive().optional().describe('Parent suite ID for nesting'),
});

async function createSuite(args: z.infer<typeof CreateSchema>) {
  const { code, ...data } = args;
  const result = await toResultAsync(getApiClient().suites.createSuite(code, data));
  return result.match(
    (response) => response.data.result,
    (e) => {
      throw createToolError(e, 'suite operation');
    },
  );
}

toolRegistry.register({
  name: 'qase_suite_create',
  title: 'Create suite',
  description: 'Create a test suite — the folder cases live in. Cost: one API call, about 0.5s.',
  help: 'Create a test suite. Nest it under another suite with `parent_id`. ...',
  schema: CreateSchema,
  handler: createSuite,
  effect: 'create',
});
```

### Testing Requirements

- All new features must have unit tests
- Maintain code coverage above 70%
- Test both success and error cases
- Use mocks to avoid real API calls

Example test:
```typescript
describe('My Operation', () => {
  it('should perform operation successfully', async () => {
    const mockClient = {
      myEntity: {
        myMethod: jest.fn().mockResolvedValue({
          data: { result: { success: true } }
        }),
      },
    };

    // Test implementation
    expect(result).toEqual({ success: true });
  });

  it('should handle errors gracefully', async () => {
    // Test error case
  });
});
```

### Documentation

- Update `docs/tools.md` for new tools
- Add JSDoc comments to functions
- Include usage examples for complex features
- Add a `CHANGELOG.md` entry with each version bump (see step 4 of the
  development workflow)

## Testing

### Running Tests

```bash
# Run all tests
npm test

# Run tests in watch mode
npm run test:watch

# Run tests with coverage
npm run test:coverage

# Run specific test file
npm test -- path/to/test.test.ts
```

### Writing Tests

- Place test files next to the code they test: `module.test.ts`
- Use descriptive test names
- Test edge cases and error conditions
- Mock external dependencies

## Debugging

### Using MCP Inspector

```bash
npm run inspector
```

The inspector provides an interactive UI for:
- Testing tools manually
- Inspecting tool schemas
- Viewing tool responses
- Debugging authentication

### Logging

Add debug logging:
```typescript
console.error('[Debug] Your debug message'); // Logs to stderr
```

## Project Structure

```
qase-mcp-server/
├── src/                    # Source code; tests sit next to it as *.test.ts
│   ├── operations-v2/      # Tools (see File Organization)
│   ├── utils/             # Registry, validation, errors
│   ├── client/            # API client
│   └── index.ts           # CLI entry point
├── docs/                  # User documentation
├── examples/              # Usage examples
├── scripts/               # Development scripts
├── build/                 # Compiled output
├── coverage/              # Test coverage reports
├── .husky/                # Git hooks
├── server.json            # MCP Registry manifest
├── Dockerfile             # Container image
├── .env.example          # Example environment file
├── package.json          # NPM configuration
├── tsconfig.json         # TypeScript configuration
├── jest.config.js        # Jest configuration
├── eslint.config.js      # ESLint configuration
└── README.md             # Documentation
```

## Release Process

The version and the `CHANGELOG.md` entry arrive with the change itself (see
step 4 of the development workflow; the pre-commit hook checks that the
versions in `package.json` and `server.json` match). After the change is
merged, a project maintainer releases it:

1. Tag the merged commit and push the tag: `git tag vX.Y.Z && git push origin vX.Y.Z`
2. The `Node package` workflow publishes the tag to npm, creates the GitHub
   release and registers the version with the MCP Registry

## Questions?

- Check the [README](README.md) for usage documentation
- Search [existing issues](https://github.com/qase-tms/qase-mcp-server/issues)
- Create a new issue if needed
- Contact: support@qase.io

## Recognition

Contributors will be recognized in:
- CHANGELOG.md for significant contributions
- GitHub contributors page
- Project documentation

Thank you for contributing to Qase MCP Server! 🎉
