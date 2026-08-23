import { test, describe, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  createServer,
  toolsDefinition,
  shouldPreview,
  formatPreview,
  delegateTask,
  handleMcpMessage,
} from "../server.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

const exec = promisify(execFile);
async function git(cwd, ...args) {
  await exec("git", args, { cwd });
}

describe("Codex Delegation MCP Server", () => {
  let repo;

  afterEach(async () => {
    if (repo) {
      await rm(repo, { recursive: true, force: true });
      repo = undefined;
    }
  });

  async function makeRepo() {
    repo = await mkdtemp(join(tmpdir(), "delegate-test-"));
    await git(repo, "init", "-q");
    await git(repo, "config", "user.email", "test@example.invalid");
    await git(repo, "config", "user.name", "Delegate Test");
    await writeFile(join(repo, "README.md"), "safe\n");
    await git(repo, "add", ".");
    await git(repo, "commit", "-qm", "initial");
  }

  test("List Tools returns delegate_task with schema and preview property", async () => {
    const tools = toolsDefinition;
    assert.equal(tools.length, 1);
    assert.equal(tools[0].name, "delegate_task");
    assert.ok(tools[0].inputSchema.properties.preview, "delegate_task must have preview property");
    assert.ok(tools[0].inputSchema.properties.task, "delegate_task must have task property");
    assert.ok(tools[0].inputSchema.properties.role, "delegate_task must have role property");
    assert.ok(tools[0].inputSchema.properties.mode, "delegate_task must have mode property");

    const server = createServer();
    const listResult = await server._requestHandlers.get(ListToolsRequestSchema.shape.method.value)({
      method: "tools/list",
    });
    assert.equal(listResult.tools.length, 1);
    assert.equal(listResult.tools[0].name, "delegate_task");
  });

  test("shouldPreview helper evaluates args and env vars correctly", () => {
    assert.equal(shouldPreview({ preview: true }), true);
    assert.equal(shouldPreview({ preview: false }), false);

    const oldVal = process.env.REQUEST_PREVIEW;
    try {
      process.env.REQUEST_PREVIEW = "1";
      assert.equal(shouldPreview({}), true);
      process.env.REQUEST_PREVIEW = "true";
      assert.equal(shouldPreview({}), true);
    } finally {
      if (oldVal !== undefined) {
        process.env.REQUEST_PREVIEW = oldVal;
      } else {
        delete process.env.REQUEST_PREVIEW;
      }
    }
  });

  test("delegate_task preview mode returns command and prompt dry-run without executing", async () => {
    const server = createServer();
    const response = await server._requestHandlers.get(CallToolRequestSchema.shape.method.value)({
      method: "tools/call",
      params: {
        name: "delegate_task",
        arguments: {
          task: "Review world generation boundaries",
          role: "world_architecture_reviewer",
          mode: "review",
          preview: true,
        },
      },
    });

    assert.ok(response.content && response.content[0]);
    const parsed = JSON.parse(response.content[0].text);
    assert.equal(parsed.preview, true);
    assert.equal(parsed.service, "codex");
    assert.equal(parsed.tool, "delegate_task");
    assert.equal(parsed.role, "world_architecture_reviewer");
    assert.equal(parsed.mode, "review");
    assert.match(parsed.prompt, /Review world generation boundaries/);
    assert.match(parsed.command, /codex exec/);
    assert.match(parsed.command, /-s read-only/);
  });

  test("validates input and handles errors cleanly", async () => {
    const invalidResult = await delegateTask({ task: "" });
    assert.equal(invalidResult.status, "failed");
    assert.match(invalidResult.summary, /task must be a non-empty string/);

    const jsonRpcResp = await handleMcpMessage({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
    });
    assert.equal(jsonRpcResp.result.tools[0].name, "delegate_task");
  });

  test("keeps implementation changes in an isolated worktree", async () => {
    await makeRepo();
    const fake = join(repo, "fake-worker.mjs");
    await writeFile(
      fake,
      "import { writeFile } from 'node:fs/promises'; const out=process.argv[process.argv.indexOf('-o')+1]; await writeFile('worker.txt','isolated'); await writeFile(out,'implemented safely');"
    );

    const result = await delegateTask(
      {
        task: "write a file",
        mode: "implement",
        repository: repo,
        timeoutSeconds: 30,
      },
      {
        workerCommand: ["node", fake],
        skipChecks: true,
      }
    );

    assert.equal(result.status, "completed");
    assert.equal(result.summary, "implemented safely");
    assert.ok(result.changedFiles.includes("worker.txt"));
    assert.notEqual(result.worktree, repo);

    // Ensure the main repository was not modified directly
    await assert.rejects(async () => {
      await exec("test", ["-e", join(repo, "worker.txt")]);
    });
  });

  test("uses compatible automatic approval flags for turbo implementation workers", async () => {
    await makeRepo();
    const fake = join(repo, "fake-worker.mjs");
    await writeFile(
      fake,
      "import { writeFile } from 'node:fs/promises'; const args=process.argv.slice(2); if (!args.includes('--approve-for-me') || args.includes('-s')) process.exit(7); const out=args[args.indexOf('-o')+1]; await writeFile(out,'turbo ok');"
    );

    const result = await delegateTask(
      {
        task: "check turbo flags",
        mode: "implement",
        turbo: true,
        repository: repo,
        timeoutSeconds: 30,
        skipChecks: true,
      },
      { workerCommand: ["node", fake] }
    );

    assert.equal(result.status, "completed");
    assert.equal(result.summary, "turbo ok");
    assert.ok(!result.changedFiles.some((f) => f.includes(".delegate-result-")));
  });

  test("queues tasks while keeping each worktree isolated", async () => {
    await makeRepo();
    const fake = join(repo, "fake-worker.mjs");
    await writeFile(
      fake,
      "import { writeFile } from 'node:fs/promises'; const out=process.argv[process.argv.indexOf('-o')+1]; await writeFile('worker.txt', process.cwd()); await writeFile(out,'ok');"
    );

    const [one, two] = await Promise.all([
      delegateTask(
        { task: "write 1", mode: "implement", repository: repo, timeoutSeconds: 30 },
        { workerCommand: ["node", fake], skipChecks: true }
      ),
      delegateTask(
        { task: "write 2", mode: "implement", repository: repo, timeoutSeconds: 30 },
        { workerCommand: ["node", fake], skipChecks: true }
      ),
    ]);

    assert.notEqual(one.worktree, two.worktree);
    assert.ok(one.changedFiles.includes("worker.txt"));
    assert.ok(two.changedFiles.includes("worker.txt"));
  });
});
