import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { createServer, toolsDefinition, shouldPreview, formatPreview } from "../server.js";
import { ListToolsRequestSchema, CallToolRequestSchema } from "@modelcontextprotocol/sdk/types.js";

describe("ElevenLabs MCP Server", () => {
  test("List Tools returns all registered tools with preview property", async () => {
    const server = createServer("test-api-key");
    const tools = toolsDefinition;
    assert.equal(tools.length, 4);

    const names = tools.map((t) => t.name);
    assert.deepEqual(names, [
      "text_to_speech",
      "generate_sound_effect",
      "list_voices",
      "get_user_usage",
    ]);

    for (const tool of tools) {
      assert.ok(tool.inputSchema.properties.preview, `Tool ${tool.name} must have preview property`);
    }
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

  test("text_to_speech preview mode returns request details without HTTP call", async () => {
    const server = createServer("test-api-key");
    // Connect dummy handler test or direct logic invocation via handler
    const response = await server._requestHandlers.get(CallToolRequestSchema.shape.method.value)({
      method: "tools/call",
      params: {
        name: "text_to_speech",
        arguments: {
          text: "Hello world preview",
          voice_id: "test_voice",
          preview: true,
        },
      },
    });

    assert.ok(response.content && response.content[0]);
    const parsed = JSON.parse(response.content[0].text);
    assert.equal(parsed.preview, true);
    assert.equal(parsed.service, "elevenlabs");
    assert.equal(parsed.tool, "text_to_speech");
    assert.equal(parsed.method, "POST");
    assert.equal(parsed.url, "https://api.elevenlabs.io/v1/text-to-speech/test_voice");
    assert.equal(parsed.payload.text, "Hello world preview");
    assert.equal(parsed.headers["xi-api-key"], "[CONFIGURED]");
  });

  test("generate_sound_effect preview mode returns expected payload", async () => {
    const server = createServer();
    const response = await server._requestHandlers.get(CallToolRequestSchema.shape.method.value)({
      method: "tools/call",
      params: {
        name: "generate_sound_effect",
        arguments: {
          prompt: "sword clashing sound",
          duration_seconds: 1.5,
          preview: true,
        },
      },
    });

    assert.ok(response.content && response.content[0]);
    const parsed = JSON.parse(response.content[0].text);
    assert.equal(parsed.preview, true);
    assert.equal(parsed.service, "elevenlabs");
    assert.equal(parsed.tool, "generate_sound_effect");
    assert.equal(parsed.url, "https://api.elevenlabs.io/v1/sound-generation");
    assert.equal(parsed.payload.prompt_influence, 0.75);
    assert.equal(parsed.payload.duration_seconds, 1.5);
  });

  test("list_voices preview mode returns request endpoint preview", async () => {
    const server = createServer();
    const response = await server._requestHandlers.get(CallToolRequestSchema.shape.method.value)({
      method: "tools/call",
      params: {
        name: "list_voices",
        arguments: {
          category: "premade",
          preview: true,
        },
      },
    });

    assert.ok(response.content && response.content[0]);
    const parsed = JSON.parse(response.content[0].text);
    assert.equal(parsed.preview, true);
    assert.equal(parsed.method, "GET");
    assert.equal(parsed.url, "https://api.elevenlabs.io/v1/voices");
  });

  test("Returns error when API key missing and not in preview mode", async () => {
    const server = createServer("");
    const response = await server._requestHandlers.get(CallToolRequestSchema.shape.method.value)({
      method: "tools/call",
      params: {
        name: "get_user_usage",
        arguments: { preview: false },
      },
    });

    assert.equal(response.isError, true);
    assert.match(response.content[0].text, /ELEVENLABS_API_KEY environment variable is not set/);
  });
});
