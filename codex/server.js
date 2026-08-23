import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";

export const ROLES = [
  "refactor_reviewer",
  "test_runner",
  "world_architecture_reviewer",
  "docs_consistency_reviewer",
];

export const MODES = ["review", "implement"];
const MAX_OUTPUT = 12_000;
const MAX_TIMEOUT_SECONDS = 3_600;
const DEFAULT_TIMEOUT_SECONDS = MAX_TIMEOUT_SECONDS;

let delegationQueue = Promise.resolve();

export const ROLE_PROMPTS = {
  refactor_reviewer:
    "Inspect the relevant plan and source boundaries. Identify the smallest safe structural extraction, ownership and cleanup risks, compatibility risks, and tests needed.",
  test_runner:
    "Run only relevant focused tests and requested project checks. Diagnose failures without changing source unless implementation mode explicitly requests it.",
  world_architecture_reviewer:
    "Focus on World, chunk generation, mutation, dimensions, persistence, and authority boundaries. Preserve the public World facade and server/worldgen compilation.",
  docs_consistency_reviewer:
    "Check REFACTOR_PLAN.md, CURRENT_FOCUS.md, feature status documents, and the actual implementation for stale or unsupported claims. Do not mark work complete unless the documented definition of done is satisfied.",
};

export function shouldPreview(args = {}) {
  const envVal = (
    process.env.REQUEST_PREVIEW ||
    process.env.DRY_RUN ||
    process.env.PREVIEW_MODE ||
    ""
  ).toLowerCase();
  return Boolean(
    args.preview ||
      envVal === "true" ||
      envVal === "1" ||
      envVal === "yes"
  );
}

export function formatPreview({
  task,
  role = "refactor_reviewer",
  mode = "review",
  repository = process.cwd(),
  baseRef = "HEAD",
  timeoutSeconds = DEFAULT_TIMEOUT_SECONDS,
  turbo = false,
  skipChecks = false,
}) {
  const commandName = process.env.CODEX_DELEGATE_COMMAND || "codex";
  const sandboxArgs =
    turbo && mode === "implement"
      ? ["--approve-for-me"]
      : ["-s", mode === "review" ? "read-only" : "workspace-write"];
  const promptText = workerPrompt({
    task,
    role,
    mode,
    repository,
    baseRef,
  });

  return {
    content: [
      {
        type: "text",
        text: JSON.stringify(
          {
            preview: true,
            service: "codex",
            tool: "delegate_task",
            role,
            mode,
            repository,
            baseRef,
            timeoutSeconds,
            turbo,
            skipChecks,
            command: `${commandName} exec --ephemeral --json --color never --cd <worktree> ${sandboxArgs.join(" ")} -o <outputFile>`,
            prompt: promptText,
            note: "Request preview mode active. No isolated worktree was created and no Codex worker was spawned.",
          },
          null,
          2
        ),
      },
    ],
  };
}

export const toolsDefinition = [
  {
    name: "delegate_task",
    description:
      "Run one bounded Codex CLI worker in an isolated git worktree and return a structured review/implementation handoff. Supports request preview mode with preview: true.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["task"],
      properties: {
        task: {
          type: "string",
          minLength: 1,
          maxLength: 12_000,
          description: "Detailed task prompt for the delegated worker.",
        },
        role: {
          type: "string",
          enum: ROLES,
          description:
            "Role context for the worker: 'refactor_reviewer', 'test_runner', 'world_architecture_reviewer', 'docs_consistency_reviewer'. Defaults to 'refactor_reviewer'.",
        },
        mode: {
          type: "string",
          enum: MODES,
          description:
            "Execution mode: 'review' (read-only worktree) or 'implement' (workspace-write). Defaults to 'review'.",
        },
        repository: {
          type: "string",
          description:
            "Absolute path to the target git repository. Defaults to current working directory.",
        },
        baseRef: {
          type: "string",
          maxLength: 256,
          description: "Git base ref or commit SHA to branch from. Defaults to 'HEAD'.",
        },
        timeoutSeconds: {
          type: "integer",
          minimum: 1,
          maximum: MAX_TIMEOUT_SECONDS,
          description: `Maximum runtime in seconds (1-${MAX_TIMEOUT_SECONDS}). Defaults to ${DEFAULT_TIMEOUT_SECONDS}.`,
        },
        skipChecks: {
          type: "boolean",
          description:
            "Skip post-worker repository test and build checks when isolated worktree cannot run them.",
        },
        turbo: {
          type: "boolean",
          description:
            "Automatically approve worker in-worktree command requests (--approve-for-me). Isolation remains enforced.",
        },
        preview: {
          type: "boolean",
          description:
            "If true, returns a dry-run preview of the delegation command and prompt without creating worktrees or spawning workers.",
        },
      },
    },
  },
];

function bounded(value, limit = MAX_OUTPUT) {
  const text = String(value ?? "");
  return text.length <= limit ? text : `${text.slice(0, limit)}\n...[truncated]`;
}

function errorResult(message) {
  return {
    status: "failed",
    summary: message,
    changedFiles: [],
    checks: [],
    blockers: [message],
  };
}

async function command(cmd, args, options = {}) {
  return new Promise((resolvePromise) => {
    const child = spawn(cmd, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const append = (current, chunk) =>
      current.length >= MAX_OUTPUT
        ? current
        : `${current}${chunk}`.slice(0, MAX_OUTPUT);
    child.stdout.on("data", (chunk) => {
      stdout = append(stdout, chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderr = append(stderr, chunk);
    });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
      setTimeout(() => {
        if (!child.killed) child.kill("SIGKILL");
      }, 2_000).unref();
    }, options.timeoutMs ?? 30_000);
    child.once("error", (error) => {
      clearTimeout(timer);
      resolvePromise({
        code: null,
        signal: null,
        timedOut,
        stdout,
        stderr: `${stderr}${error.message}`,
      });
    });
    child.once("close", (code, signal) => {
      clearTimeout(timer);
      resolvePromise({ code, signal, timedOut, stdout, stderr });
    });
  });
}

async function git(cwd, args, timeoutMs = 30_000) {
  return command("git", args, { cwd, timeoutMs });
}

export function validateInput(input = {}) {
  if (!input || typeof input !== "object") {
    throw new Error("Input must be an object.");
  }
  if (typeof input.task !== "string" || !input.task.trim()) {
    throw new Error("task must be a non-empty string.");
  }
  if (input.task.length > 12_000) {
    throw new Error("task is too long (maximum 12000 characters).");
  }
  if (input.role !== undefined && !ROLES.includes(input.role)) {
    throw new Error(`role must be one of: ${ROLES.join(", ")}.`);
  }
  if (input.mode !== undefined && !MODES.includes(input.mode)) {
    throw new Error("mode must be review or implement.");
  }
  if (
    input.repository !== undefined &&
    (typeof input.repository !== "string" || !isAbsolute(input.repository))
  ) {
    throw new Error("repository must be an absolute path.");
  }
  if (
    input.baseRef !== undefined &&
    (typeof input.baseRef !== "string" ||
      !input.baseRef.trim() ||
      input.baseRef.length > 256 ||
      /[\0\n\r]/.test(input.baseRef))
  ) {
    throw new Error("baseRef must be a safe, non-empty git ref.");
  }
  if (
    input.timeoutSeconds !== undefined &&
    (!Number.isInteger(input.timeoutSeconds) ||
      input.timeoutSeconds < 1 ||
      input.timeoutSeconds > MAX_TIMEOUT_SECONDS)
  ) {
    throw new Error(
      `timeoutSeconds must be between 1 and ${MAX_TIMEOUT_SECONDS}.`
    );
  }
  if (
    input.skipChecks !== undefined &&
    typeof input.skipChecks !== "boolean"
  ) {
    throw new Error("skipChecks must be a boolean.");
  }
  if (input.turbo !== undefined && typeof input.turbo !== "boolean") {
    throw new Error("turbo must be a boolean.");
  }
}

export function workerPrompt({ task, role, mode, repository, baseRef }) {
  const editRule =
    mode === "review"
      ? "This is review mode: do not edit files and do not create commits."
      : "This is implementation mode: make only the requested changes in this worktree; do not push, deploy, contact external services, or modify outside this worktree.";
  return [
    `You are a bounded worker for repository ${repository}.`,
    `Work from git base ref ${baseRef}.`,
    "Read AGENTS.md and every file under docs/ before acting; they are project source-of-truth.",
    `Role guidance: ${ROLE_PROMPTS[role] || ""}`,
    editRule,
    "Never read, print, or include secrets, credentials, .env files, or account data. Do not use the live deployment or port 19010.",
    `Task:\n${task}`,
    "At the end, report a concise summary, blockers, files changed, and checks run. Do not spawn additional agents.",
  ].join("\n\n");
}

async function runChecks(worktree, changedFiles, timeoutMs) {
  const checks = [];
  const run = async (args) => {
    const result = await command(args[0], args.slice(1), {
      cwd: worktree,
      timeoutMs,
    });
    checks.push({
      command: args.join(" "),
      status: result.code === 0 ? "passed" : "failed",
      output: bounded(
        `${result.stdout}${result.stderr ? `\n${result.stderr}` : ""}`
      ),
    });
  };
  await run(["git", "status", "--short"]);
  await run(["git", "diff", "--stat"]);
  await run(["npm", "test"]);
  await run(["npm", "run", "build"]);
  if (
    changedFiles.some((file) =>
      /(^|\/)(server\.cjs|chunkStore\.cjs|src\/.*world|src\/game\/.*chunk|world-config\.json)/.test(
        file
      )
    )
  ) {
    await run(["npm", "run", "build:worldgen"]);
  }
  return checks;
}

export function delegateTask(rawInput, options = {}) {
  const run = delegationQueue.then(
    () => delegateTaskNow(rawInput, options),
    () => delegateTaskNow(rawInput, options)
  );
  delegationQueue = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

async function delegateTaskNow(rawInput, options = {}) {
  try {
    validateInput(rawInput);
  } catch (error) {
    return errorResult(error.message);
  }

  const input = {
    role: "refactor_reviewer",
    mode: "review",
    baseRef: "HEAD",
    timeoutSeconds: DEFAULT_TIMEOUT_SECONDS,
    ...rawInput,
  };

  const repository = resolve(input.repository ?? process.cwd());
  const repoCheck = await git(repository, ["rev-parse", "--show-toplevel"]);
  if (repoCheck.code !== 0) {
    return errorResult(`repository is not a git worktree: ${repository}`);
  }
  const repoRoot = resolve(repoCheck.stdout.trim());
  const baseCheck = await git(repoRoot, [
    "rev-parse",
    "--verify",
    `${input.baseRef}^{commit}`,
  ]);
  if (baseCheck.code !== 0) {
    return errorResult(`baseRef does not resolve to a commit: ${input.baseRef}`);
  }

  const suffix = randomUUID().slice(0, 8);
  const worktree = await mkdtemp(join(tmpdir(), "codex-delegate-"));
  const branch = `codex/delegate-${suffix}`;
  const added = await git(
    repoRoot,
    ["worktree", "add", "-b", branch, worktree, input.baseRef],
    60_000
  );
  if (added.code !== 0) {
    await rm(worktree, { recursive: true, force: true });
    return errorResult(
      `could not create isolated worktree: ${bounded(added.stderr || added.stdout)}`
    );
  }

  const commandName =
    options.workerCommand?.[0] ??
    process.env.CODEX_DELEGATE_COMMAND ??
    "codex";
  const commandArgs = options.workerCommand
    ? options.workerCommand.slice(1)
    : [];
  const outputFile = join(worktree, `.delegate-result-${suffix}.txt`);

  // `--approve-for-me` selects Codex's workspace-write automatic-review mode;
  // this CLI rejects combining it with an explicit `-s` flag. Review workers
  // remain explicitly read-only, while normal implement workers explicitly
  // request workspace-write.
  const sandboxArgs =
    input.turbo && input.mode === "implement"
      ? ["--approve-for-me"]
      : ["-s", input.mode === "review" ? "read-only" : "workspace-write"];

  const workerArgs = [
    ...commandArgs,
    "exec",
    "--ephemeral",
    "--json",
    "--color",
    "never",
    "--cd",
    worktree,
    ...sandboxArgs,
    "-o",
    outputFile,
    workerPrompt({ ...input, repository: repoRoot }),
  ];

  const worker = await command(commandName, workerArgs, {
    cwd: worktree,
    timeoutMs: input.timeoutSeconds * 1000,
    env: { ...process.env, CODEX_DELEGATION_ACTIVE: "1" },
  });

  let workerSummary = "";
  try {
    workerSummary = (await readFile(outputFile, "utf8")).trim();
  } catch {
    workerSummary = bounded(worker.stdout || worker.stderr);
  }
  await rm(outputFile, { force: true });

  const changed = await git(worktree, ["status", "--short"]);
  const changedFiles = changed.stdout
    .split("\n")
    .filter(Boolean)
    .map((line) => line.slice(3).trim())
    .filter(Boolean);
  const diff = await git(worktree, ["diff", "--stat", `${input.baseRef}...HEAD`]);

  const checks =
    worker.timedOut || input.skipChecks || options.skipChecks
      ? []
      : await runChecks(
          worktree,
          changedFiles,
          Math.max(30_000, Math.min(input.timeoutSeconds * 1000, 300_000))
        );

  const status = worker.timedOut
    ? "timed_out"
    : worker.code === 0 && checks.every((check) => check.status !== "failed")
    ? "completed"
    : "failed";

  const blockers = [];
  if (worker.timedOut) {
    blockers.push(
      `Worker exceeded the ${input.timeoutSeconds}s timeout and was terminated.`
    );
  }
  if (worker.code !== 0 && !worker.timedOut) {
    blockers.push(
      `Worker exited with code ${worker.code ?? "unknown"}${
        worker.stderr ? `: ${bounded(worker.stderr, 2_000)}` : "."
      }`
    );
  }
  if (input.mode === "review" && changedFiles.length) {
    blockers.push(
      "Review worker reported file changes; inspect the worktree before using its result."
    );
  }

  return {
    status,
    summary: bounded(
      workerSummary || "Worker completed without a final summary."
    ),
    worktree,
    branch,
    changedFiles,
    diffStat: bounded(diff.stdout),
    checks,
    blockers,
  };
}

export function createServer(options = {}) {
  const server = new Server(
    {
      name: "codex-delegator",
      version: "1.0.0",
    },
    {
      capabilities: {
        tools: {},
      },
    }
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    return {
      tools: toolsDefinition,
    };
  });

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args = {} } = request.params;
    if (name !== "delegate_task") {
      return {
        isError: true,
        content: [
          {
            type: "text",
            text: `Tool not found: ${name}`,
          },
        ],
      };
    }

    if (shouldPreview(args)) {
      return formatPreview(args);
    }

    try {
      const result = await delegateTask(args, options);
      return {
        isError: result.status === "failed" || result.status === "timed_out",
        structuredContent: result,
        content: [
          {
            type: "text",
            text: JSON.stringify(result, null, 2),
          },
        ],
      };
    } catch (error) {
      return {
        isError: true,
        content: [
          {
            type: "text",
            text: `Error executing ${name}: ${error.message}`,
          },
        ],
      };
    }
  });

  return server;
}

export async function handleMcpMessage(message, options = {}) {
  if (message.method === "initialize") {
    return {
      jsonrpc: "2.0",
      id: message.id,
      result: {
        protocolVersion: "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "codex-delegator", version: "1.0.0" },
      },
    };
  }
  if (message.method === "notifications/initialized") return null;
  if (message.method === "tools/list") {
    return { jsonrpc: "2.0", id: message.id, result: { tools: toolsDefinition } };
  }
  if (message.method === "tools/call" && message.params?.name === "delegate_task") {
    const args = message.params.arguments || {};
    if (shouldPreview(args)) {
      const preview = formatPreview(args);
      return {
        jsonrpc: "2.0",
        id: message.id,
        result: preview,
      };
    }
    const result = await delegateTask(args, options);
    return {
      jsonrpc: "2.0",
      id: message.id,
      result: {
        structuredContent: result,
        content: [{ type: "text", text: JSON.stringify(result) }],
        isError: result.status === "failed" || result.status === "timed_out",
      },
    };
  }
  return {
    jsonrpc: "2.0",
    id: message.id,
    error: { code: -32601, message: `Unknown method or tool: ${message.method}` },
  };
}

if (
  process.argv[1] &&
  (import.meta.url === `file://${resolve(process.argv[1])}` ||
    import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
) {
  const server = createServer();
  const transport = new StdioServerTransport();
  server
    .connect(transport)
    .then(() => {
      console.error("Codex delegation MCP server running on stdio");
    })
    .catch((error) => {
      console.error("Fatal error running Codex delegation MCP server:", error);
      process.exit(1);
    });
}
