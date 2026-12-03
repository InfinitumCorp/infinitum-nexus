/**
 * Actions-style CI helpers (Labyrinth item 5): workflow discovery, runner label
 * resolution and commit status rollup for required status checks on pull requests.
 *
 * YAML is parsed by the caller; this module only decides which files count, which
 * runner a job asks for, and whether required checks have passed.
 */

export const LABYRINTH_WORKFLOW_DIR = ".labyrinth/workflows";
export const GITHUB_WORKFLOW_DIR = ".github/workflows";
export const DEFAULT_LINUX_RUNNER = "ubuntu-latest";

export interface DiscoveredWorkflow {
  readonly path: string;
  readonly source: "labyrinth" | "github";
  readonly name: string;
}

export interface WorkflowDiscovery {
  readonly workflows: readonly DiscoveredWorkflow[];
  /** A `.github` workflow with the same file name as a `.labyrinth` one; the Labyrinth file wins. */
  readonly shadowed: readonly string[];
  readonly rejected: readonly { path: string; reason: "unsafe-path" | "not-yaml" | "outside-workflow-dir" }[];
}

function unsafePath(path: string): boolean {
  if (path === "" || path.startsWith("/") || path.includes("\\") || path.includes("\0")) return true;
  if (/^[A-Za-z]:/.test(path)) return true;
  return path.split("/").some(part => part === ".." || part === "");
}

/** Accepts workflow files under `.labyrinth/workflows` and `.github/workflows` (`.yml` or `.yaml`). */
export function discoverWorkflows(paths: readonly string[]): WorkflowDiscovery {
  const workflows: DiscoveredWorkflow[] = [];
  const rejected: { path: string; reason: "unsafe-path" | "not-yaml" | "outside-workflow-dir" }[] = [];
  const shadowed: string[] = [];
  const labyrinthNames = new Set<string>();
  const seen = [...new Set(paths)].sort();
  for (const path of seen) {
    if (unsafePath(path)) {
      rejected.push({ path, reason: "unsafe-path" });
      continue;
    }
    const source = path.startsWith(`${LABYRINTH_WORKFLOW_DIR}/`)
      ? "labyrinth"
      : path.startsWith(`${GITHUB_WORKFLOW_DIR}/`)
        ? "github"
        : null;
    if (source === null) {
      if (/\.ya?ml$/.test(path) && /(^|\/)\.(labyrinth|github)\//.test(path)) {
        rejected.push({ path, reason: "outside-workflow-dir" });
      }
      continue;
    }
    const name = path.slice(path.lastIndexOf("/") + 1);
    if (!/\.ya?ml$/.test(name)) {
      rejected.push({ path, reason: "not-yaml" });
      continue;
    }
    if (source === "labyrinth") labyrinthNames.add(name);
    workflows.push({ path, source, name });
  }
  const kept = workflows.filter(w => {
    if (w.source === "github" && labyrinthNames.has(w.name)) {
      shadowed.push(w.path);
      return false;
    }
    return true;
  });
  return { workflows: kept, shadowed, rejected };
}

export type RunnerLabels = readonly string[];

const RUNNER_EXPRESSION = /^\$\{\{\s*vars\.([A-Za-z_][A-Za-z0-9_]*)\s*\|\|\s*'([^']+)'\s*\}\}$/;

/**
 * Resolves `runs-on`. Only one expression shape is accepted:
 * `${{ vars.NAME || 'default' }}`, where NAME is a repository variable. Any other
 * expression fails closed. An empty or missing variable falls back to the default.
 */
export function resolveRunnerLabels(runsOn: string | readonly string[], vars: Readonly<Record<string, string | undefined>>): RunnerLabels {
  const items = typeof runsOn === "string" ? [runsOn] : [...runsOn];
  return items.map(item => {
    if (!item.includes("${{")) return item.trim();
    const match = RUNNER_EXPRESSION.exec(item.trim());
    if (!match) throw new Error(`unsupported runs-on expression: ${item}`);
    const value = vars[match[1] as string]?.trim();
    return value ? value : (match[2] as string);
  }).filter(label => label !== "");
}

export type CheckState = "pending" | "success" | "failure" | "error";
export interface CommitStatus {
  readonly context: string;
  readonly state: CheckState;
}

export type RollupState = "success" | "pending" | "failure";

/**
 * Rolls up statuses for branch protection. `statuses` is ordered oldest to newest, so the
 * latest status per context wins. A required context with no status is pending. A
 * failed or errored required context is a failure. Non-required contexts are ignored.
 */
export function rollupRequiredChecks(statuses: readonly CommitStatus[], required: readonly string[]): RollupState {
  const latest = new Map<string, CheckState>();
  for (const status of statuses) latest.set(status.context, status.state);
  let pending = false;
  for (const context of new Set(required)) {
    const state = latest.get(context);
    if (state === "failure" || state === "error") return "failure";
    if (state !== "success") pending = true;
  }
  return pending ? "pending" : "success";
}
