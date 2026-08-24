import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import axios from "axios";
import fs from "fs";
import path from "path";

const MESHY_API_KEY = process.env.MESHY_API_KEY;
const API_URL_V2 = "https://api.meshy.ai/openapi/v2";
const API_URL_V1 = "https://api.meshy.ai/openapi/v1";

export function shouldPreview(args = {}) {
  const envVal = (process.env.REQUEST_PREVIEW || process.env.DRY_RUN || process.env.PREVIEW_MODE || "").toLowerCase();
  return Boolean(args.preview || envVal === "true" || envVal === "1" || envVal === "yes");
}

export function formatPreview({ tool, method, url, headers = {}, data = null, expectedOutput = null, apiKey = MESHY_API_KEY }) {
  const redactedApiKey = apiKey ? `Bearer [CONFIGURED]` : `Bearer [NOT SET]`;
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify(
          {
            preview: true,
            service: "meshy",
            tool,
            method,
            url,
            headers: {
              Authorization: redactedApiKey,
              "Content-Type": "application/json",
              ...headers,
            },
            payload: data,
            expected_output: expectedOutput,
            note: "Request preview mode active. No API request was sent to Meshy.ai and no credits were consumed.",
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
    name: "text_to_3d_preview",
    description:
      "Generate a 3D model preview from a text prompt. Use model_type: 'lowpoly' for game assets. Set preview: true to preview request without spending credits.",
    inputSchema: {
      type: "object",
      properties: {
        prompt: {
          type: "string",
          description: "Text description of the 3D model (e.g. 'a stylized medieval stone keep castle'). Max 600 chars.",
        },
        ai_model: {
          type: "string",
          enum: ["meshy-5", "meshy-6", "latest"],
          description: "Defaults to 'meshy-6'.",
          default: "meshy-6",
        },
        model_type: {
          type: "string",
          enum: ["standard", "lowpoly"],
          description: "'lowpoly' for low-poly game assets.",
          default: "standard",
        },
        negative_prompt: {
          type: "string",
          description: "Elements to avoid in generation",
        },
        target_polycount: {
          type: "number",
          description: "Target face/poly count, 100-300,000. Defaults to 30000.",
        },
        decimation_mode: {
          type: "number",
          enum: [1, 2, 3, 4],
          description: "Adaptive polycount reduction level; overrides target_polycount if set.",
        },
        should_remesh: {
          type: "boolean",
          description: "Whether to perform quad/triangle remeshing.",
          default: true,
        },
        topology: {
          type: "string",
          enum: ["quad", "triangle"],
          description: "Mesh topology type when remeshing is enabled.",
          default: "triangle",
        },
        auto_size: {
          type: "boolean",
          description: "Let Meshy pick a sensible real-world scale for the model.",
        },
        origin_at: {
          type: "string",
          enum: ["bottom", "center"],
          description: "Where the model's local origin sits.",
        },
        preview: {
          type: "boolean",
          description: "If true, returns request preview payload without calling Meshy API.",
          default: false,
        },
      },
      required: ["prompt"],
    },
  },
  {
    name: "text_to_image",
    description:
      "Generate a 2D concept-art image from a text prompt. Set preview: true to preview request without spending credits.",
    inputSchema: {
      type: "object",
      properties: {
        prompt: {
          type: "string",
          description: "Text description of concept-art image.",
        },
        ai_model: {
          type: "string",
          enum: ["nano-banana", "nano-banana-2", "nano-banana-pro", "gpt-image-2"],
          description: "Which image model to use. Defaults to 'nano-banana'.",
          default: "nano-banana",
        },
        aspect_ratio: {
          type: "string",
          description: "e.g. '1:1', '16:9', '9:16', '4:3', '3:4'. Defaults to '1:1'.",
          default: "1:1",
        },
        preview: {
          type: "boolean",
          description: "If true, returns request preview payload without calling Meshy API.",
          default: false,
        },
      },
      required: ["prompt"],
    },
  },
  {
    name: "image_to_3d_preview",
    description:
      "Generate a textured 3D model directly from a concept art image URL or task_id. Recommends 'meshy-t2' (Smart Topology) for fast, clean game asset geometry. Set preview: true for dry-run.",
    inputSchema: {
      type: "object",
      properties: {
        image_url: {
          type: "string",
          description: "HTTP URL or base64 data URI of concept art image.",
        },
        input_task_id: {
          type: "string",
          description: "Task ID of completed text_to_image task.",
        },
        ai_model: {
          type: "string",
          enum: ["meshy-5", "meshy-6", "latest", "meshy-t1", "meshy-t2"],
          description: "'meshy-t2' is recommended (Smart Topology). Legacy 'meshy-t1' auto-upgrades to 'meshy-t2'.",
          default: "meshy-t2",
        },
        model_type: {
          type: "string",
          enum: ["standard", "smart-topology"],
        },
        target_polycount: {
          type: "number",
        },
        should_remesh: {
          type: "boolean",
        },
        topology: {
          type: "string",
          enum: ["quad", "triangle"],
        },
        should_texture: {
          type: "boolean",
          default: true,
        },
        enable_pbr: {
          type: "boolean",
        },
        texture_prompt: {
          type: "string",
        },
        texture_image_url: {
          type: "string",
        },
        texture_resolution: {
          type: "string",
          enum: ["2k", "4k", "8k"],
          default: "2k",
        },
        preview: {
          type: "boolean",
          description: "If true, returns request preview payload without calling Meshy API.",
          default: false,
        },
      },
      required: [],
    },
  },
  {
    name: "text_to_3d_refine",
    description:
      "Refine and texture a 3D model from a completed preview task. Set preview: true for dry-run.",
    inputSchema: {
      type: "object",
      properties: {
        preview_task_id: {
          type: "string",
          description: "The ID of the completed preview task.",
        },
        enable_pbr: {
          type: "boolean",
          default: true,
        },
        texture_resolution: {
          type: "string",
          enum: ["2k", "4k", "8k"],
        },
        texture_prompt: {
          type: "string",
        },
        texture_image_url: {
          type: "string",
        },
        ai_model: {
          type: "string",
          enum: ["meshy-5", "meshy-6", "latest"],
        },
        remove_lighting: {
          type: "boolean",
        },
        preview: {
          type: "boolean",
          description: "If true, returns request preview payload without calling Meshy API.",
          default: false,
        },
      },
      required: ["preview_task_id"],
    },
  },
  {
    name: "get_task_status",
    description:
      "Get the status and result URLs of a Meshy task. Set preview: true for dry-run.",
    inputSchema: {
      type: "object",
      properties: {
        task_id: {
          type: "string",
          description: "The ID of the Meshy task.",
        },
        task_type: {
          type: "string",
          enum: ["text-to-3d", "image-to-3d", "text-to-image", "rigging", "animation"],
          default: "text-to-3d",
        },
        preview: {
          type: "boolean",
          description: "If true, returns request preview payload without calling Meshy API.",
          default: false,
        },
      },
      required: ["task_id"],
    },
  },
  {
    name: "download_model",
    description:
      "Download the generated 3D model to local target directory. Set preview: true for dry-run.",
    inputSchema: {
      type: "object",
      properties: {
        task_id: {
          type: "string",
          description: "The ID of completed Meshy task.",
        },
        task_type: {
          type: "string",
          enum: ["text-to-3d", "image-to-3d", "rigging", "animation"],
          default: "text-to-3d",
        },
        format: {
          type: "string",
          default: "glb",
        },
        asset: {
          type: "string",
        },
        filename: {
          type: "string",
        },
        output_dir: {
          type: "string",
        },
        preview: {
          type: "boolean",
          description: "If true, returns request preview payload without calling Meshy API.",
          default: false,
        },
      },
      required: ["task_id"],
    },
  },
  {
    name: "rig_character",
    description:
      "Rig a textured humanoid model via Meshy Rigging API. Set preview: true for dry-run.",
    inputSchema: {
      type: "object",
      properties: {
        input_task_id: {
          type: "string",
        },
        model_url: {
          type: "string",
        },
        height_meters: {
          type: "number",
          default: 1.7,
        },
        texture_image_url: {
          type: "string",
        },
        preview: {
          type: "boolean",
          description: "If true, returns request preview payload without calling Meshy API.",
          default: false,
        },
      },
      required: [],
    },
  },
  {
    name: "create_animation",
    description:
      "Apply a named animation from Meshy animation library to a rigged character. Set preview: true for dry-run.",
    inputSchema: {
      type: "object",
      properties: {
        rig_task_id: {
          type: "string",
        },
        action_id: {
          type: "number",
        },
        fps: {
          type: "number",
          enum: [24, 25, 30, 60],
        },
        preview: {
          type: "boolean",
          description: "If true, returns request preview payload without calling Meshy API.",
          default: false,
        },
      },
      required: ["rig_task_id", "action_id"],
    },
  },
  {
    name: "list_animation_library",
    description:
      "List, search, or inspect available animations and action IDs from the Meshy Animation Library (https://docs.meshy.ai/en/api/animation-library) to use with create_animation.",
    inputSchema: {
      type: "object",
      properties: {
        search: {
          type: "string",
          description: "Filter animations by keyword in name or subcategory (e.g. 'walk', 'idle', 'sword', 'kick', 'dance').",
        },
        category: {
          type: "string",
          description: "Filter animations by category (e.g. 'WalkAndRun', 'DailyActions', 'Fighting', 'Dancing', 'BodyMovements', 'Sports', 'Expressions').",
        },
        action_id: {
          type: "number",
          description: "Lookup a specific animation by action_id (e.g. 0 for Idle, 1 for Walking_Woman).",
        },
        preview: {
          type: "boolean",
          description: "If true, returns request preview payload without calling Meshy API.",
          default: false,
        },
      },
      required: [],
    },
  },
];

export function createServer(apiKey = MESHY_API_KEY) {
  const server = new Server(
    {
      name: "meshy-mcp-server",
      version: "1.5.0",
    },
    {
      capabilities: {
        tools: {},
      },
    }
  );

  const meshyApi = axios.create({
    baseURL: API_URL_V2,
    headers: {
      Authorization: `Bearer ${apiKey || ""}`,
      "Content-Type": "application/json",
    },
  });

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    return { tools: toolsDefinition };
  });

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args = {} } = request.params;

    const isPreview = shouldPreview(args);

    try {
      if (name === "text_to_3d_preview") {
        const payload = {
          mode: "preview",
          prompt: args.prompt,
          ai_model: args.ai_model || "meshy-6",
          model_type: args.model_type || "standard",
        };
        if (args.negative_prompt) payload.negative_prompt = args.negative_prompt;
        if (args.target_polycount) payload.target_polycount = args.target_polycount;
        if (args.decimation_mode) payload.decimation_mode = args.decimation_mode;
        if (typeof args.should_remesh === "boolean") payload.should_remesh = args.should_remesh;
        if (args.topology) payload.topology = args.topology;
        if (typeof args.auto_size === "boolean") payload.auto_size = args.auto_size;
        if (args.origin_at) payload.origin_at = args.origin_at;

        const url = `${API_URL_V2}/text-to-3d`;

        if (isPreview) {
          return formatPreview({
            tool: name,
            method: "POST",
            url,
            data: payload,
            expectedOutput: "JSON task object with task ID for text-to-3d preview generation",
            apiKey,
          });
        }

        const response = await meshyApi.post("/text-to-3d", payload);
        return {
          content: [{ type: "text", text: JSON.stringify(response.data, null, 2) }],
        };
      }

      if (name === "text_to_image") {
        const payload = {
          ai_model: args.ai_model || "nano-banana",
          prompt: args.prompt,
        };
        if (args.aspect_ratio) payload.aspect_ratio = args.aspect_ratio;

        const url = `${API_URL_V1}/text-to-image`;

        if (isPreview) {
          return formatPreview({
            tool: name,
            method: "POST",
            url,
            data: payload,
            expectedOutput: "JSON task object with task ID for text-to-image generation",
            apiKey,
          });
        }

        const response = await meshyApi.post(`${API_URL_V1}/text-to-image`, payload);
        return {
          content: [{ type: "text", text: JSON.stringify(response.data, null, 2) }],
        };
      }

      if (name === "image_to_3d_preview") {
        if (!args.image_url && !args.input_task_id) {
          throw new Error("Provide either image_url or input_task_id.");
        }
        const payload = {};
        if (args.image_url) payload.image_url = args.image_url;
        if (args.input_task_id) payload.input_task_id = args.input_task_id;

        // Auto-upgrade legacy meshy-t1 to meshy-t2 (smart-topology)
        let model = args.ai_model;
        if (model === "meshy-t1") {
          model = "meshy-t2";
        }
        if (model) payload.ai_model = model;

        if (args.model_type) {
          payload.model_type = args.model_type;
        } else if (model === "meshy-t2" || args.ai_model === "meshy-t1") {
          payload.model_type = "smart-topology";
        }
        if (args.target_polycount) payload.target_polycount = args.target_polycount;
        if (typeof args.should_remesh === "boolean") payload.should_remesh = args.should_remesh;
        if (args.topology) payload.topology = args.topology;
        if (typeof args.should_texture === "boolean") payload.should_texture = args.should_texture;
        if (typeof args.enable_pbr === "boolean") payload.enable_pbr = args.enable_pbr;
        if (args.texture_prompt) payload.texture_prompt = args.texture_prompt;
        if (args.texture_image_url) payload.texture_image_url = args.texture_image_url;
        if (args.texture_resolution) payload.texture_resolution = args.texture_resolution;

        const url = `${API_URL_V1}/image-to-3d`;

        if (isPreview) {
          return formatPreview({
            tool: name,
            method: "POST",
            url,
            data: payload,
            expectedOutput: "JSON task object with task ID for image-to-3d generation",
            apiKey,
          });
        }

        const response = await meshyApi.post(`${API_URL_V1}/image-to-3d`, payload);
        return {
          content: [{ type: "text", text: JSON.stringify(response.data, null, 2) }],
        };
      }

      if (name === "text_to_3d_refine") {
        const payload = {
          mode: "refine",
          preview_task_id: args.preview_task_id,
          enable_pbr: args.enable_pbr !== false,
        };
        if (args.texture_resolution) payload.texture_resolution = args.texture_resolution;
        if (args.texture_prompt) payload.texture_prompt = args.texture_prompt;
        if (args.texture_image_url) payload.texture_image_url = args.texture_image_url;
        if (args.ai_model) payload.ai_model = args.ai_model;
        if (typeof args.remove_lighting === "boolean") payload.remove_lighting = args.remove_lighting;

        const url = `${API_URL_V2}/text-to-3d`;

        if (isPreview) {
          return formatPreview({
            tool: name,
            method: "POST",
            url,
            data: payload,
            expectedOutput: "JSON task object with task ID for text-to-3d refine generation",
            apiKey,
          });
        }

        const response = await meshyApi.post("/text-to-3d", payload);
        return {
          content: [{ type: "text", text: JSON.stringify(response.data, null, 2) }],
        };
      }

      if (name === "get_task_status") {
        const url =
          args.task_type === "image-to-3d" ? `${API_URL_V1}/image-to-3d/${args.task_id}`
          : args.task_type === "text-to-image" ? `${API_URL_V1}/text-to-image/${args.task_id}`
          : args.task_type === "rigging" ? `${API_URL_V1}/rigging/${args.task_id}`
          : args.task_type === "animation" ? `${API_URL_V1}/animations/${args.task_id}`
          : `${API_URL_V2}/text-to-3d/${args.task_id}`;

        if (isPreview) {
          return formatPreview({
            tool: name,
            method: "GET",
            url,
            expectedOutput: "JSON object containing task status, progress percentage, and asset model_urls",
            apiKey,
          });
        }

        const response = await meshyApi.get(url);
        return {
          content: [{ type: "text", text: JSON.stringify(response.data, null, 2) }],
        };
      }

      if (name === "rig_character") {
        if (!args.input_task_id && !args.model_url) {
          throw new Error("Provide either input_task_id or model_url.");
        }
        const payload = {};
        if (args.input_task_id) payload.input_task_id = args.input_task_id;
        if (args.model_url) payload.model_url = args.model_url;
        payload.height_meters = args.height_meters || 1.7;
        if (args.texture_image_url) payload.texture_image_url = args.texture_image_url;

        const url = `${API_URL_V1}/rigging`;

        if (isPreview) {
          return formatPreview({
            tool: name,
            method: "POST",
            url,
            data: payload,
            expectedOutput: "JSON task object for rigging character",
            apiKey,
          });
        }

        const response = await meshyApi.post(`${API_URL_V1}/rigging`, payload);
        return {
          content: [{ type: "text", text: JSON.stringify(response.data, null, 2) }],
        };
      }

      if (name === "create_animation") {
        const payload = {
          rig_task_id: args.rig_task_id,
          action_id: args.action_id,
        };
        if (args.fps) {
          payload.post_process = { operation_type: "change_fps", fps: args.fps };
        }

        const url = `${API_URL_V1}/animations`;

        if (isPreview) {
          return formatPreview({
            tool: name,
            method: "POST",
            url,
            data: payload,
            expectedOutput: "JSON task object for character animation generation",
            apiKey,
          });
        }

        const response = await meshyApi.post(`${API_URL_V1}/animations`, payload);
        return {
          content: [{ type: "text", text: JSON.stringify(response.data, null, 2) }],
        };
      }

      if (name === "list_animation_library") {
        const url = "https://docs.meshy.ai/en/api/animation-library";

        if (isPreview) {
          return formatPreview({
            tool: name,
            method: "GET",
            url,
            expectedOutput: "JSON array of available animation objects with action_id, name, category, and subcategory",
            apiKey,
          });
        }

        let library = [];
        try {
          const libraryPath = new URL("./animation_library.json", import.meta.url);
          library = JSON.parse(fs.readFileSync(libraryPath, "utf-8"));
        } catch (e) {
          library = [];
        }

        let filtered = library;

        if (typeof args.action_id === "number") {
          filtered = filtered.filter((item) => item.action_id === args.action_id);
        }

        if (args.category) {
          const catLower = args.category.toLowerCase();
          filtered = filtered.filter((item) => item.category.toLowerCase().includes(catLower));
        }

        if (args.search) {
          const searchLower = args.search.toLowerCase();
          filtered = filtered.filter(
            (item) =>
              item.name.toLowerCase().includes(searchLower) ||
              item.subcategory.toLowerCase().includes(searchLower) ||
              item.category.toLowerCase().includes(searchLower)
          );
        }

        const categories = [...new Set(library.map((item) => item.category))];

        const responseObj = {
          reference_url: url,
          total_animations: library.length,
          available_categories: categories,
          matched_count: filtered.length,
          animations: filtered,
        };

        return {
          content: [{ type: "text", text: JSON.stringify(responseObj, null, 2) }],
        };
      }

      if (name === "download_model") {
        const endpoint =
          args.task_type === "image-to-3d" ? `${API_URL_V1}/image-to-3d/${args.task_id}`
          : args.task_type === "rigging" ? `${API_URL_V1}/rigging/${args.task_id}`
          : args.task_type === "animation" ? `${API_URL_V1}/animations/${args.task_id}`
          : `${API_URL_V2}/text-to-3d/${args.task_id}`;

        const targetDir = args.output_dir || path.resolve(process.cwd(), "assets/models");
        const format = args.format || "glb";
        const file = args.filename || `${args.task_id}.${format}`;
        const targetPath = path.join(targetDir, file);

        if (isPreview) {
          return formatPreview({
            tool: name,
            method: "GET",
            url: endpoint,
            expectedOutput: `Fetch task details from ${endpoint} and download resulting model asset to ${targetPath}`,
            apiKey,
          });
        }

        const taskRes = await meshyApi.get(endpoint);
        const task = taskRes.data;

        if (task.status !== "SUCCEEDED") {
          throw new Error(`Task status is ${task.status}. Cannot download until SUCCEEDED.`);
        }

        let modelUrl;
        if (args.task_type === "rigging") {
          const asset = args.asset || "rigged_character_glb";
          const flat = {
            rigged_character_glb: task.result?.rigged_character_glb_url,
            rigged_character_fbx: task.result?.rigged_character_fbx_url,
            walking_glb: task.result?.basic_animations?.walking_glb_url,
            walking_fbx: task.result?.basic_animations?.walking_fbx_url,
            walking_armature_glb: task.result?.basic_animations?.walking_armature_glb_url,
            running_glb: task.result?.basic_animations?.running_glb_url,
            running_fbx: task.result?.basic_animations?.running_fbx_url,
            running_armature_glb: task.result?.basic_animations?.running_armature_glb_url,
          };
          modelUrl = flat[asset];
          if (!modelUrl) {
            throw new Error(`No rigging asset "${asset}" found. Available: ${JSON.stringify(flat)}`);
          }
        } else if (args.task_type === "animation") {
          const asset = args.asset || "animation_glb";
          const flat = {
            animation_glb: task.result?.animation_glb_url,
            animation_fbx: task.result?.animation_fbx_url,
            processed_usdz: task.result?.processed_usdz_url,
            processed_armature_fbx: task.result?.processed_armature_fbx_url,
            processed_animation_fps_fbx: task.result?.processed_animation_fps_fbx_url,
          };
          modelUrl = flat[asset];
          if (!modelUrl) {
            throw new Error(`No animation asset "${asset}" found. Available: ${JSON.stringify(flat)}`);
          }
        } else {
          modelUrl = task.model_urls?.[format] || task.model_urls?.glb;
          if (!modelUrl) {
            throw new Error(`No ${format} model URL found in task results. Available URLs: ${JSON.stringify(task.model_urls)}`);
          }
        }

        if (!fs.existsSync(targetDir)) {
          fs.mkdirSync(targetDir, { recursive: true });
        }

        const fileRes = await axios({
          method: "get",
          url: modelUrl,
          responseType: "stream",
        });

        const writer = fs.createWriteStream(targetPath);
        fileRes.data.pipe(writer);

        await new Promise((resolve, reject) => {
          writer.on("finish", resolve);
          writer.on("error", reject);
        });

        return {
          content: [
            {
              type: "text",
              text: `Successfully downloaded 3D model to ${targetPath}\n\nTask details: ${JSON.stringify(task, null, 2)}`,
            },
          ],
        };
      }

      throw new Error(`Tool not found: ${name}`);
    } catch (error) {
      const errorMsg = error.response ? JSON.stringify(error.response.data) : error.message;
      return {
        isError: true,
        content: [{ type: "text", text: `Error executing ${name}: ${errorMsg}` }],
      };
    }
  });

  return server;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const server = createServer();
  const transport = new StdioServerTransport();
  server.connect(transport).then(() => {
    console.error("Meshy MCP server running on stdio");
  }).catch((error) => {
    console.error("Fatal error running Meshy MCP server:", error);
    process.exit(1);
  });
}
