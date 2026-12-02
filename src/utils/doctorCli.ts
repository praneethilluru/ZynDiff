// `zyndiff doctor` — report (and optionally repair) a stale legacy Claude Code plugin install.
// repairs go through the `claude` cli; claude's own json registry is never edited here.

import { basename } from "node:path";
import { PRODUCT } from "../core/product";
import { homeDataDir } from "../core/dataDir";
import { pendingLegacyDataDirs } from "../core/migration/dataDir";
import { listMigrationConflicts } from "../core/migration/dataDirConflicts";
import { agentTargets } from "../core/agentTargets";
import { marketplaceAlreadyOurs } from "../core/migration/agentPluginsSwap";
import { confirmProceed } from "./confirm";
import { agentChecks, agentPlanLines, findAgentIssues, repairAgents } from "./doctorAgents";
import { diagnoseClaudePlugins, readClaudePluginState, type Check, type CheckLevel, type RepairStep } from "./claudePlugins";
import { fetchReleaseTags } from "../core/updateCheck";
import { fetchReleaseStatus, UPDATE_CHECK_OPT_OUT, updateCheckDisabled, updateHint } from "../core/updateNotice";

export interface DoctorOptions { fix: boolean; yes: boolean; }

const CLAUDE_CLI = "claude";
const BADGE: Record<CheckLevel, string> = { ok: "OK  ", warn: "WARN", fail: "FAIL", info: "INFO" };
const RELOAD_HINT = `start a new Claude Code session (or run /reload-plugins) so the ${PRODUCT.name} MCP server replaces ${PRODUCT.legacyName}`;

const render = (step: RepairStep, args = step.args) => `${CLAUDE_CLI} ${args.join(" ")}`;

// `plugin install` prompts before trusting a marketplace-declared command; --yes accepts it.
const stepArgs = (step: RepairStep, yes: boolean) =>
  yes && step.args[1] === "install" ? [...step.args, "--yes"] : step.args;

function printPlan(plan: RepairStep[], heading: string, yes = false): void {
  console.log(`\n${heading}`);
  for (const step of plan) console.log(`  ${render(step, stepArgs(step, yes))}`);
}

// runs the plan through the `claude` cli, sequentially, stopping on the first real failure.
function applyPlan(plan: RepairStep[], claude: string, yes: boolean): boolean {
  for (const step of plan) {
    const args = stepArgs(step, yes);
    console.log(`\n${render(step, args)}`);
    const result = Bun.spawnSync({ cmd: [claude, ...args], stdio: ["inherit", "inherit", "pipe"] });
    const stderr = result.stderr?.toString() ?? "";
    if (stderr) process.stderr.write(stderr);
    if (result.exitCode === 0) continue;
    // a retry re-adds a marketplace that's already ours: fine, carry on
    const integration = agentTargets().find((target) => target.id === CLAUDE_CLI)?.integration;
    if (integration?.kind === "plugin" && marketplaceAlreadyOurs(integration, step.args)) continue;
    // an older claude code may not have the subcommand: leave removals to the user, but never go on past a failed install
    if (/unknown (command|option)/i.test(stderr) && step.args[1] !== "install" && step.args[2] !== "add") {
      console.log(`  unsupported by this ${CLAUDE_CLI} version — run it yourself: ${render(step, args)}`);
      continue;
    }
    console.error(`\nstep failed (exit ${result.exitCode}): ${render(step, args)}`);
    return false;
  }
  return true;
}

// live release check (doctor is explicit, so no throttle); skipped when the user opted out.
async function releaseCheck(productRoot: string, fetchTags: () => Promise<string[]>): Promise<Check> {
  const label = "release";
  if (updateCheckDisabled()) return { level: "info", label, detail: `check disabled (${PRODUCT.envPrefix}${UPDATE_CHECK_OPT_OUT})` };
  const status = await fetchReleaseStatus(productRoot, fetchTags);
  if (!status) return { level: "info", label, detail: "could not reach GitHub" };
  return status.behind
    ? { level: "warn", label, detail: `v${status.latest} available — ${updateHint()}` }
    : { level: "ok", label, detail: `v${status.current} is the latest` };
}

// `fetchTags` is injectable so tests never reach GitHub.
export async function runDoctorCommand(opts: DoctorOptions, productRoot: string, fetchTags = fetchReleaseTags): Promise<void> {
  const state = readClaudePluginState();
  const usingLegacyDataDir = basename(homeDataDir()) === PRODUCT.legacyDataDir;
  const { checks, plan, ok } = diagnoseClaudePlugins(
    state, Bun.which(PRODUCT.name) ?? undefined, Bun.which(PRODUCT.legacyName) ?? undefined, usingLegacyDataDir,
  );
  const pending = pendingLegacyDataDirs();
  if (pending.length > 0) {
    checks.push({ level: "warn", label: "data migration", detail: `${pending.join(", ")} not yet moved to ~/${PRODUCT.dataDir} (deferred or failed); relaunch ${PRODUCT.name} once old ${PRODUCT.legacyName} processes have exited` });
  }
  const parked = listMigrationConflicts();
  if (parked.length > 0) {
    checks.push({ level: "info", label: "migration conflicts", detail: `${parked.length} old review record(s) clashed with different ones and were set aside, nothing lost: ${parked.join(", ")}` });
  }
  const issues = findAgentIssues();
  const agentRepairs = agentPlanLines(issues);
  checks.push(...agentChecks(issues), await releaseCheck(productRoot, fetchTags));
  const healthy = ok && issues.length === 0;

  console.log(`${PRODUCT.name} doctor — agent plugin health (${state.configDir})\n`);
  const width = Math.max(...checks.map((check) => check.label.length));
  for (const check of checks) console.log(`  ${BADGE[check.level]}  ${check.label.padEnd(width)}  ${check.detail}`);

  if (plan.length === 0 && agentRepairs.length === 0) {
    console.log(`\nnothing to repair`);
    if (!healthy) process.exit(1);
    return;
  }

  const printAll = (heading: string, yes = false) => {
    if (plan.length > 0) printPlan(plan, heading, yes);
    if (agentRepairs.length === 0) return;
    if (plan.length === 0) console.log(`\n${heading}`);
    for (const line of agentRepairs) console.log(`  ${line}`);
  };

  if (!opts.fix) {
    printAll("To repair, run:");
    console.log(`\nor let ${PRODUCT.name} run them: ${PRODUCT.name} doctor --fix`);
    if (!healthy) process.exit(1);
    return;
  }

  const claude = Bun.which(CLAUDE_CLI);
  printAll("plan:", opts.yes);
  if (!(await confirmProceed(opts.yes))) return;

  // each agent is repaired on its own: a missing or failing cli only marks that agent incomplete
  const incomplete: string[] = [];
  if (agentRepairs.length > 0) incomplete.push(...repairAgents(issues));
  if (plan.length > 0) {
    if (!claude) {
      printPlan(plan, `\`${CLAUDE_CLI}\` is not on PATH — run these yourself:`, opts.yes);
      incomplete.push(`Claude Code: \`${CLAUDE_CLI}\` is not on PATH`);
    } else if (!applyPlan(plan, claude, opts.yes)) incomplete.push("Claude Code: a repair step failed");
  }

  if (incomplete.length > 0) {
    console.error(`\nrepairs incomplete:\n${incomplete.map((item) => `  ${item}`).join("\n")}`);
    process.exit(1);
  }
  console.log(`\ndone — ${RELOAD_HINT}`);
}
