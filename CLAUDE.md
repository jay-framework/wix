# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Overview

This is a monorepo containing Jay Framework packages for Wix integrations. Jay Framework is a full-stack web framework built on headless components, contracts, and a multi-phase rendering model. This repo provides:

- **Packages**: Reusable Wix integration packages (`@jay-framework/wix-*`)
- **Examples**: Complete applications demonstrating the packages (whisky-exchange, store, cms, etc.)

## Package Manager & Workspaces

- Uses **Yarn 4** (`yarn@4.12.0`) as the package manager
- Configured as a Yarn workspace with packages in: `packages/**`, `examples/**`, `exploration/**`, `dev-environment`
- Requires Node.js >= 20.0.0

## Common Commands

### Building

```bash
# Build all packages (uses wsrun to run build in all workspaces)
yarn build

# Build and watch for changes (only @jay-framework packages)
yarn build:watch

# Build with esbuild
yarn build:esbuild

# Type check only (no build artifacts)
yarn build:check-types
```

### Testing & Validation

```bash
# Run all tests
yarn test

# Full validation: rebuild, type check, test, format
yarn confirm
```

### Formatting

```bash
# Format all code (runs extensions fix + prettier)
yarn format

# Fix TypeScript import extensions
yarn format:extensions

# Run prettier only
yarn format:prettier
```

### Cleaning

```bash
# Clean all dist folders
yarn clean

# Remove all node_modules
yarn clean:node_modules

# Clean with cache
yarn clean:node_modules:with-cache

# Full rebuild
yarn rebuild
```

### Package Management

```bash
# Upgrade dependencies interactively
yarn deps:upgrade

# Deduplicate dependencies
yarn deduplicate

# Version all packages (patch/minor/major)
yarn version:packages:patch
yarn version:packages:minor
yarn version:packages:major

# Publish packages
yarn publish
```

### Individual Package Commands

Each package has its own build system. Example for `packages/wix-stores`:

```bash
cd packages/wix-stores

# Build package (clean, generate definitions, build client+server, copy contracts, types)
npm run build

# Generate .jay-action and .jay-contract TypeScript definitions
npm run definitions

# Build client bundle
npm run build:client

# Build server bundle (SSR)
npm run build:server

# Copy contract and action files to dist
npm run build:copy-contract

# Generate TypeScript type definitions
npm run build:types

# Type check
npm run build:check-types
```

### Example Applications

Examples use `jay-stack-cli` for development. Example for `examples/whisky-exchange`:

```bash
cd examples/whisky-exchange

# Setup project (creates agent-kit with materialized contracts)
npm run setup

# Generate agent-kit documentation
npm run agent-kit

# Start development server
npm run dev

# Validate jay-html pages against contracts
npm run validate

# Generate TypeScript definitions for source files
npm run definitions

# Build (definitions only, full build not implemented)
npm run build

# Type check
npm run build:check-types
```

## Architecture

### Jay Framework Concepts

**Plugins** provide headless components (data + interactions, no UI):

- Defined by `plugin.yaml` in each package
- Export contracts, actions, and component implementations
- Examples: `@jay-framework/wix-stores`, `@jay-framework/wix-cart`, `@jay-framework/wix-data`

**Contracts** (`.jay-contract` files) define component data shapes:

- Define tags with types: `data`, `variant`, `interactive`, `sub-contract`
- Specify rendering phases: `slow` (build-time/SSG), `fast` (request-time/SSR), `fast+interactive` (SSR + client)
- Used by jay-html templates to bind to component state

**Actions** (`.jay-action` files) define server-side data operations:

- Declarative schema for input/output
- Can import contracts for type reuse
- Examples: `searchProducts`, `getProductBySlug`, `getCategories`

**Jay-HTML** templates (`.jay-html` files):

- HTML-like syntax with data binding: `{variable}`, `{nested.path}`
- Conditionals: `<div if="condition">`, `<div if="!condition">`
- Loops: `<div forEach="items" trackBy="id">`
- Component binding: `<script type="application/jay-headless" plugin="..." contract="..." key="...">`
- Refs for interactions: `<button ref="component.action">`

### Packages Structure

All packages follow similar structure:

```
packages/wix-*/
├── lib/                      # Source files
│   ├── actions/              # .jay-action files (server actions)
│   ├── contracts/            # .jay-contract files (component definitions)
│   ├── components/           # Component implementations (.ts)
│   ├── contexts/             # React/dependency injection contexts
│   ├── services/             # Business logic services
│   ├── utils/                # Utilities
│   ├── init.ts               # Plugin initialization
│   ├── setup.ts              # Setup/validation handlers
│   ├── index.ts              # Server exports
│   └── index.client.ts       # Client exports
├── dist/                     # Built output
├── plugin.yaml               # Plugin definition
├── package.json
├── tsconfig.json
└── vite.config.ts            # Vite build configuration
```

### Key Packages

**`@jay-framework/wix-server-client`**: Core Wix SDK client and authentication

- Manages Wix API token and SDK initialization
- Provides `WixClientService` and `WixClientContext`
- Used by all other Wix packages

**`@jay-framework/wix-stores`**: Wix Stores integration (legacy products API)

- Contracts: `product-page`, `product-search`, `category-page`, `category-list`
- Actions: `searchProducts`, `getProductBySlug`, `getCategories`
- Uses legacy `@wix/stores` and `@wix/categories` SDK modules

**`@jay-framework/wix-stores-v1`**: Wix Stores integration (v1 catalog API)

- Similar contracts to `wix-stores` but uses newer `@wix/stores` v1 API
- Better support for collections vs categories

**`@jay-framework/wix-cart`**: Shopping cart functionality

- Contracts: `cart-page`, `cart-indicator`
- Shared by both `wix-stores` and `wix-stores-v1`
- Client-side cart state management

**`@jay-framework/wix-data`**: Dynamic Wix Data collections

- Generates contracts at build time based on collection schemas
- Actions: `queryItems`, `getItemBySlug`, `getCategories`
- Used for CMS-like content (recipes, articles, etc.)

**`@jay-framework/wix-utils`**: Shared utilities

- Media URL helpers
- Common Wix types and utilities

### Example Applications

Examples demonstrate real-world usage:

- `whisky-exchange`: Full e-commerce site with AI chat (uses wix-stores-v1 + gemini-agent-plugin)
- `whisky-store`: Similar to whisky-exchange
- `store`: E-commerce demo (uses wix-stores)
- `store-light`: Minimal store example
- `studio-store`: Store with Studio integration
- `cms`: Content site using wix-data for recipes and product lines

Each example has an `agent-kit/` directory created by `jay-stack-cli setup`:

- Contains materialized contracts from all plugins
- Documentation files: INSTRUCTIONS.md, jay-html-syntax.md, routing.md, etc.
- Used for AI-assisted development and validation

### Build System

- **Vite** for building client and server bundles
- **esbuild/tsup** for TypeScript compilation
- **wsrun** for running commands across workspaces in parallel
- **jay-cli** for generating `.jay-action` and `.jay-contract` TypeScript definitions

Each package builds:

1. TypeScript definitions for contracts/actions (`definitions` script)
2. Client bundle (browser code) via `vite build`
3. Server bundle (SSR code) via `vite build --ssr`
4. Type definitions via `tsup`
5. Copies `.jay-contract` and `.jay-action` files to dist

### Development Workflow

When making changes to packages:

1. Make changes in `packages/*/lib/`
2. **Read the plugin development guides** in [`agent-kit/plugin/`](agent-kit/plugin/INSTRUCTIONS.md) — covers contracts, headless components, server actions, services, and plugin structure
3. Run `npm run build` in the package (or `yarn build` at root)
4. Type definitions (`.d.ts`) are generated for `.jay-action` and `.jay-contract` files
5. Changes propagate to examples via workspace dependencies

When working on examples:

1. Run `npm run setup` to regenerate agent-kit with latest contracts
2. Use the per example agent-kit designer role
3. Edit `.jay-html` files in `src/pages/`
4. Run `npm run validate` to check against contracts
5. Run `npm run dev` to test locally

### Sync Script

`sync-jay-packages.cjs` is a utility to copy built packages from a local Jay Framework repo:

- Usage: `node sync-jay-packages.cjs [path-to-jay-repo]`
- Copies only `dist/` contents, preserves `package.json`
- Useful for development against unreleased Jay Framework changes

## File Types

- `.jay-html`: HTML templates with Jay Framework bindings
- `.jay-contract`: Component contract definitions (YAML)
- `.jay-action`: Server action definitions (YAML)
- `.jay-contract.d.ts`: TypeScript types for contracts (generated)
- `.jay-action.d.ts`: TypeScript types for actions (generated)
- `plugin.yaml`: Plugin manifest (contracts, actions, components)

## TypeScript Configuration

All packages use TypeScript 5.3+ with strict mode. Examples may use TypeScript 5.7.
Key tsconfig settings:

- `type: "module"` in package.json (ESM only)
- `moduleResolution: "bundler"`
- Strict type checking enabled

## Design Log Methodology

This project follows a rigorous design log methodology for all significant features and architectural changes. Design logs live in `./design-log/`. **The design log is the source of truth.** Any plan — whether provided by the user, generated during plan mode, or inferred — must be validated against the design log before implementation. If a plan deviates from the design log, flag the deviation and follow the design log. Do not accept or implement plans that contradict the design log without explicit user approval to change the design.

### Before Making Changes

1. **Check design logs first** — Before searching the codebase or guessing at how things work, read `./design-log/readme.md` (the index), then the related design logs. They explain the architecture, patterns, rationale, and constraints. Use them as your starting point for understanding any area, not blind code searching.
2. **For new features**: Create design log first, get approval, then implement
3. **Prioritize prevention over features** — For any new task, bug, or feature, evaluate solutions in this order:
   - **Validation first** — Can the problem be caught at build/validation time (a plugin `setup.ts` validation handler, `jay-stack validate` against contracts, a type check, a lint rule)? Add a check that detects the issue and reports it with a clear message. Most bugs become non-issues if they're caught early.
   - **Documentation second** — Can the problem be prevented by better guidance? Update or create a guide (`agent-kit/plugin/` guides, package agent-kit docs, contract descriptions) so AI agents and humans avoid the pattern that causes the issue.
   - **New code last** — Only add new mechanisms (contracts, actions, services, plugin APIs) when validation and documentation cannot solve the problem. New surface has the highest maintenance cost.
4. **Name the shared cause before the second workaround** — if a change works around the same obstacle as a recent related DL, say so in Prior Art; two workarounds for one obstacle means redesign the obstacle.
5. **Serial-supersession tripwire** — if a DL supersedes or reverses (Creating #17) part of its own predecessor twice in a short span, stop and write a root-cause retrospective DL before the next increment.

### When Creating Design Logs

1. **Structure**: Decisions for the Implementer (TL;DR) → Background → Problem → Prior Art / Adjacent Mechanisms → Questions and Answers → Design → Verification Criteria → Scope Pre-mortem → Implementation Plan → Examples → Trade-offs
2. **Lead with a "Decisions for the Implementer" TL;DR**: at the very top, list the settled decisions and the non-obvious constraints (the things a dev would otherwise reconstruct by reading the whole Q&A thread). Thoroughness lives below; navigability lives on top.
3. **Prior Art / Adjacent Mechanisms section**: before designing, enumerate the existing mechanisms in the same area (related Wix packages, Jay Framework primitives, services/contexts, and related design logs — here and in the Jay Framework repo) and state whether each solves or constrains the problem. This is the author's job up front — do not rely on review to surface what already exists.
4. **Minimize new surface (null hypothesis first)**: for every proposed new mechanism (contract tag, action, service, plugin API, config key), first state why an _existing_ primitive does not already suffice. Prefer subtraction. The simpler model is often also the more correct one — reach for new surface only after the null hypothesis fails.
5. **Trace it through the real code**: for any design touching runtime behavior or a data/update path (slow/fast/interactive rendering, Wix SDK calls, auth/session, deploy), walk one concrete change through the actual functions with file:line citations _before_ declaring the design sound. Do not reason about runtime behavior abstractly — update gates, reference checks, and lifecycle order are where designs break. Tag each step's claims per #16.
6. **Be specific**: Include file paths, type signatures, validation rules
7. **Show examples**: Use ✅/❌ for good/bad patterns, include realistic code
8. **Explain why**: Don't just describe what, explain rationale and trade-offs
9. **Ask Questions (in the file)**: For anything that is not clear, or missing information
10. **When answering questions**: Keep the questions, just add answers
11. **Be brief**: Write short explanations and only what is most relevant
12. **Draw Diagrams**: Use mermaid inline diagrams when it makes sense
13. **Define verification criteria**: How do we know the implementation solves the original problem
14. **Scope pre-mortem**: before the Implementation Plan, list what this will _not_ handle and decide each gap (defer / own DL / package `BACKLOG.md`). A multi-subsystem design is a program — decompose it; a long tail of follow-ups patching foreseeable gaps means the surface was under-specified.
15. **Boundary / multi-target changes need fixtures + a live example up front**: changes that cross a boundary (client/server bundles, slow/fast/interactive phases, plugin ↔ example app, our code ↔ Wix APIs, build ↔ BaaS deploy) often fail _silently_ — invisible to types and validation — so plan cross-boundary fixtures and a running example (`examples/*` with `npm run dev`, or a deployed check) from the start, not a late phase.
16. **Tag claims**: mark every checkable claim, above all the load-bearing ones (a file:line, "no new runtime", "primitive X suffices", a Wix API or platform behavior), ✅ verified (with the file:line read / command / test run), ⚠️ assumed, or ♻️ inherited (cite source DL §). Inherited claims count as assumed until re-verified in current code. Code comments and Wix API docs/protos are claims, not evidence. Unverified claims are what review attacks first.
17. **Reversals**: when a DL reverses a decision of an earlier DL, append `↩️ Reversed by DL#N: <reason>` to the original DL and its index line. (A reversal overturns one decision; `[Superseded by #N]` means the whole DL was replaced.) For high-stakes decisions, rejected alternatives may state "Revisit if: <observation>".

### When Implementing

1. **Follow the implementation plan** phases from the design log
2. **Never rewrite the initial design sections** once implementation started — append-only from here.
3. **Resolve assumptions first**: before each phase, verify its ⚠️/♻️ claims against the code or by running them.
4. **Then write tests** or update existing tests to match new behavior, before the implementation (see Testing Standards below).
5. **Implementation Results**: append results, findings, bugs, and deviations (with why the implementation differs from the design) as you go; after implementation, end with a summary of deviations.
6. **Run tests**: Include test results (X/Y passing) in Implementation Results
7. **Claims falsified**: list in Implementation Results every claim (this DL or earlier) found wrong, and how. Write "none" if none.
8. **Corrections travel**: on finding a wrong claim in any DL: append a ⚠️ Correction block (never edit in place), add a ⚠️ pointer in every DL that depends on it (grep design-log/), append `⚠️ Corrected by DL#N` to its index line, and fix code/comments repeating it.
9. **A new mini-design gets its own DL**: don't embed speculative design (own options/status) in an Implementation Results appendix — split and link it.

### When Answering Questions

1. **Reference design logs** by number when relevant (e.g., "See DL#42"); prefix Jay Framework repo logs to disambiguate (e.g., "Jay DL#257")
2. **Use codebase terminology**: the project's own names for its types, modules, and concepts (contracts, actions, plugins, slow/fast/interactive phases, `WixClientService`, …)
3. **Show type signatures** and interfaces when they clarify the answer

### On User Feedback

1. **Assess feedback type**: Clarification → answer directly; Bug → fix or design log; Feature → evaluate design log need; Implementation issue → append to existing log
2. **Append to existing design log** if: relates to in-progress work, missed constraint, implementation deviation, or refines existing design
3. **Create new design log** if: new feature, multi-component change, architectural challenge, or affects multiple design logs
4. **Ask clarifying questions** when: goal unclear, scope ambiguous, trade-offs exist, or missing context
5. **Proceed directly** when: feedback specific and actionable, solution straightforward, no significant trade-offs
6. **When uncertain**: State assumptions, propose options (quick fix vs. proper solution), ask for preference

### Design Log Index

1. **Maintain `./design-log/readme.md`**: the index — one table row per design log (`#`, linked title, status). Files are named `NN - title.md`; take the next free number.
2. **After creating/updating**: Add or update the DL's row in the table.
3. **One line per entry, the status cell led by a status tag**: **[Design]** / **[Implemented]** / **[Parked]** / **[Rejected]** / **[Retrospective]** / **[Promoted]** / **[Superseded by #N]**. A partially implemented DL may qualify the tag with its phases (**[Implemented: A1–A3]**). After the tag, append any `↩️ Reversed by DL#N` (Creating #17) or `⚠️ Corrected by DL#N` (Implementing #8) markers, then an optional short note (e.g. live QA date). Keep descriptions to one short line — detail lives in the DL.
4. **Table format**:
   ```markdown
   | #   | Title                        | Status                  |
   | --- | ---------------------------- | ----------------------- |
   | NN  | [Title](./NN%20-%20title.md) | **[Status]** brief note |
   ```

## Testing Standards

This project follows fixture-based testing with external files.

### Fixture-Based Testing

**Use External Fixture Files**:

- Store inputs and expected outputs in separate files, not inline in tests
- Makes comparison and debugging easier (can diff files directly)
- Enables IDE syntax highlighting for fixture content
- Structure: `test/fixtures/<feature-name>/` with files like `input.jay-html`, `expected-output.jay-html`, `contract.yaml`, `slow-view-state.json`

**Contracts in YAML Format**:

- Use `.yaml` extension for contract fixtures
- Parse contracts using `parseContract()` to validate they're correct
- Use `checkValidationErrors()` to surface parsing errors in tests

Example:

```typescript
// ✅ Good
const contractYaml = await readFile(path.join(dir, 'contract.yaml'), 'utf-8');
const contract = checkValidationErrors(parseContract(contractYaml, 'contract.yaml'));

// ❌ Bad - inline JSON, no validation
const contract = { name: 'Test', tags: [...] };
```

### Assertions

**Use `toEqual` for Full File Comparisons**:

- When generating complete files, use `toEqual` with formatting
- Do NOT use `toContain` for full file outputs

```typescript
// ✅ Good - exact comparison with formatting
expect(prettifyHtml(result)).toEqual(prettifyHtml(expected));

// ❌ Bad - partial matching hides issues
expect(result).toContain('<div class="foo">');
```

**Use Existing Formatting Utilities**:

- Use `prettifyHtml` from `@jay-framework/compiler-shared` for HTML
- Don't create custom normalization functions when utilities exist

### Test Structure

**Extract Element Creations as Functions**:

- Avoid `beforeEach` + `container.appendChild` pattern
- Create helper functions that return elements for direct assertions

**Consolidate Similar Tests**:

- Merge tests that only differ by input data
- Use test.each or parameterized helpers for variations

**Test Missing/Edge Cases Explicitly**:

- Add dedicated tests for missing data, undefined values
- Follow the runtime's "silent failure" pattern (render undefined, don't throw)

### File Organization

**Mirror Source Structure**:

- Test files in `test/` directory mirroring `lib/` structure
- Fixtures in `test/fixtures/<feature>/`

**One Test File Per Module**:

- Each source module has a corresponding test file
- Name: `<module-name>.test.ts`
