import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { createServer, toolsDefinition, shouldPreview } from "../server.js";
import { ListToolsRequestSchema, CallToolRequestSchema } from "@modelcontextprotocol/sdk/types.js";

describe("Meshy MCP Server", () => {
  test("List Tools returns 8 tools with preview property", async () => {
    const tools = toolsDefinition;
    assert.equal(tools.length, 8);

    const names = tools.map((t) => t.name);
    assert.deepEqual(names, [
      "text_to_3d_preview",
      "text_to_image",
      "image_to_3d_preview",
      "text_to_3d_refine",
      "get_task_status",
      "download_model",
      "rig_character",
      "create_animation",
    ]);

    for (const tool of tools) {
      assert.ok(tool.inputSchema.properties.preview, `Tool ${tool.name} must have preview property`);
    }
  });

  test("text_to_3d_preview preview mode returns request payload and endpoint without API call", async () => {
    const server = createServer("test-meshy-key");
    const response = await server._requestHandlers.get(CallToolRequestSchema.shape.method.value)({
      method: "tools/call",
      params: {
        name: "text_to_3d_preview",
        arguments: {
          prompt: "a lowpoly medieval watchtower",
          model_type: "lowpoly",
          preview: true,
        },
      },
    });

    assert.ok(response.content && response.content[0]);
    const parsed = JSON.parse(response.content[0].text);
    assert.equal(parsed.preview, true);
    assert.equal(parsed.service, "meshy");
    assert.equal(parsed.tool, "text_to_3d_preview");
    assert.equal(parsed.method, "POST");
    assert.equal(parsed.url, "https://api.meshy.ai/openapi/v2/text-to-3d");
    assert.equal(parsed.payload.prompt, "a lowpoly medieval watchtower");
    assert.equal(parsed.payload.model_type, "lowpoly");
    assert.equal(parsed.headers.Authorization, "Bearer [CONFIGURED]");
  });

  test("text_to_image preview mode returns v1 endpoint preview", async () => {
    const server = createServer("test-meshy-key");
    const response = await server._requestHandlers.get(CallToolRequestSchema.shape.method.value)({
      method: "tools/call",
      params: {
        name: "text_to_image",
        arguments: {
          prompt: "concept art of a fantasy chest",
          ai_model: "nano-banana",
          preview: true,
        },
      },
    });

    assert.ok(response.content && response.content[0]);
    const parsed = JSON.parse(response.content[0].text);
    assert.equal(parsed.preview, true);
    assert.equal(parsed.url, "https://api.meshy.ai/openapi/v1/text-to-image");
    assert.equal(parsed.payload.prompt, "concept art of a fantasy chest");
  });

  test("image_to_3d_preview automatically sets smart-topology for meshy-t2", async () => {
    const server = createServer("test-meshy-key");
    const response = await server._requestHandlers.get(CallToolRequestSchema.shape.method.value)({
      method: "tools/call",
      params: {
        name: "image_to_3d_preview",
        arguments: {
          image_url: "https://example.com/chest.png",
          ai_model: "meshy-t2",
          preview: true,
        },
      },
    });

    assert.ok(response.content && response.content[0]);
    const parsed = JSON.parse(response.content[0].text);
    assert.equal(parsed.preview, true);
    assert.equal(parsed.url, "https://api.meshy.ai/openapi/v1/image-to-3d");
    assert.equal(parsed.payload.model_type, "smart-topology");
  });

  test("get_task_status preview mode returns correct v1/v2 endpoint preview based on task_type", async () => {
    const server = createServer("test-meshy-key");
    
    // Test default text-to-3d (v2)
    const res1 = await server._requestHandlers.get(CallToolRequestSchema.shape.method.value)({
      method: "tools/call",
      params: {
        name: "get_task_status",
        arguments: { task_id: "task_123", preview: true },
      },
    });
    const parsed1 = JSON.parse(res1.content[0].text);
    assert.equal(parsed1.url, "https://api.meshy.ai/openapi/v2/text-to-3d/task_123");

    // Test image-to-3d (v1)
    const res2 = await server._requestHandlers.get(CallToolRequestSchema.shape.method.value)({
      method: "tools/call",
      params: {
        name: "get_task_status",
        arguments: { task_id: "task_456", task_type: "image-to-3d", preview: true },
      },
    });
    const parsed2 = JSON.parse(res2.content[0].text);
    assert.equal(parsed2.url, "https://api.meshy.ai/openapi/v1/image-to-3d/task_456");
  });

  test("rig_character preview mode validates input requirements", async () => {
    const server = createServer("test-meshy-key");
    
    // Errors if neither input_task_id nor model_url provided
    const errRes = await server._requestHandlers.get(CallToolRequestSchema.shape.method.value)({
      method: "tools/call",
      params: {
        name: "rig_character",
        arguments: { preview: true },
      },
    });
    assert.equal(errRes.isError, true);
    assert.match(errRes.content[0].text, /Provide either input_task_id or model_url/);

    // Passes when input_task_id provided
    const passRes = await server._requestHandlers.get(CallToolRequestSchema.shape.method.value)({
      method: "tools/call",
      params: {
        name: "rig_character",
        arguments: { input_task_id: "task_789", preview: true },
      },
    });
    const parsed = JSON.parse(passRes.content[0].text);
    assert.equal(parsed.preview, true);
    assert.equal(parsed.url, "https://api.meshy.ai/openapi/v1/rigging");
    assert.equal(parsed.payload.input_task_id, "task_789");
  });
});
