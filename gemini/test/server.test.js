import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { createServer, toolsDefinition, shouldPreview, formatPreview } from "../server.js";
import { CallToolRequestSchema } from "@modelcontextprotocol/sdk/types.js";

describe("Gemini MCP Server", () => {
  test("List Tools returns all registered tools with preview property", async () => {
    const tools = toolsDefinition;
    assert.equal(tools.length, 3);

    const names = tools.map((t) => t.name);
    assert.deepEqual(names, ["generate_image", "generate_text", "list_models"]);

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

  test("generate_image preview mode returns request details without HTTP call", async () => {
    const server = createServer("test-api-key");
    const response = await server._requestHandlers.get(CallToolRequestSchema.shape.method.value)({
      method: "tools/call",
      params: {
        name: "generate_image",
        arguments: {
          prompt: "a watercolor fox in a forest",
          filename: "fox.png",
          preview: true,
        },
      },
    });

    assert.ok(response.content && response.content[0]);
    const parsed = JSON.parse(response.content[0].text);
    assert.equal(parsed.preview, true);
    assert.equal(parsed.service, "gemini");
    assert.equal(parsed.tool, "generate_image");
    assert.equal(parsed.method, "POST");
    assert.equal(
      parsed.url,
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-image:generateContent"
    );
    assert.equal(parsed.payload.contents[0].parts[0].text, "a watercolor fox in a forest");
    assert.equal(parsed.headers["x-goog-api-key"], "[CONFIGURED]");
  });

  test("generate_image preview mode includes placeholder for input images", async () => {
    const server = createServer("test-api-key");
    const response = await server._requestHandlers.get(CallToolRequestSchema.shape.method.value)({
      method: "tools/call",
      params: {
        name: "generate_image",
        arguments: {
          prompt: "add a sunset background",
          input_image_paths: ["./some/local/image.png"],
          preview: true,
        },
      },
    });

    const parsed = JSON.parse(response.content[0].text);
    const parts = parsed.payload.contents[0].parts;
    assert.equal(parts.length, 2);
    assert.equal(parts[1].inlineData.mimeType, "image/png");
    assert.match(parts[1].inlineData.data, /some\/local\/image\.png/);
  });

  test("generate_text preview mode returns request details", async () => {
    const server = createServer("test-api-key");
    const response = await server._requestHandlers.get(CallToolRequestSchema.shape.method.value)({
      method: "tools/call",
      params: {
        name: "generate_text",
        arguments: {
          prompt: "Say hello",
          preview: true,
        },
      },
    });

    const parsed = JSON.parse(response.content[0].text);
    assert.equal(parsed.tool, "generate_text");
    assert.equal(
      parsed.url,
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent"
    );
  });

  test("list_models preview mode returns request endpoint preview", async () => {
    const server = createServer("test-api-key");
    const response = await server._requestHandlers.get(CallToolRequestSchema.shape.method.value)({
      method: "tools/call",
      params: {
        name: "list_models",
        arguments: { preview: true },
      },
    });

    const parsed = JSON.parse(response.content[0].text);
    assert.equal(parsed.preview, true);
    assert.equal(parsed.method, "GET");
    assert.equal(parsed.url, "https://generativelanguage.googleapis.com/v1beta/models");
  });

  test("Returns error when API key missing and not in preview mode", async () => {
    const server = createServer("");
    const response = await server._requestHandlers.get(CallToolRequestSchema.shape.method.value)({
      method: "tools/call",
      params: {
        name: "list_models",
        arguments: { preview: false },
      },
    });

    assert.equal(response.isError, true);
    assert.match(response.content[0].text, /GEMINI_API_KEY environment variable is not set/);
  });
});
