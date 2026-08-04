import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import axios from "axios";
import fs from "fs";
import path from "path";

const ELEVENLABS_API_KEY = process.env.ELEVENLABS_API_KEY;
const API_URL = "https://api.elevenlabs.io/v1";

export function shouldPreview(args = {}) {
  const envVal = (process.env.REQUEST_PREVIEW || process.env.DRY_RUN || process.env.PREVIEW_MODE || "").toLowerCase();
  return Boolean(args.preview || envVal === "true" || envVal === "1" || envVal === "yes");
}

export function formatPreview({ tool, method, endpoint, headers = {}, data = null, expectedOutput = null, apiKey = ELEVENLABS_API_KEY }) {
  const redactedApiKey = apiKey ? "[CONFIGURED]" : "[NOT SET]";
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify(
          {
            preview: true,
            service: "elevenlabs",
            tool,
            method,
            url: `${API_URL}${endpoint}`,
            headers: {
              "xi-api-key": redactedApiKey,
              "Content-Type": "application/json",
              ...headers,
            },
            payload: data,
            expected_output: expectedOutput,
            note: "Request preview mode active. No API request was sent to ElevenLabs and no credits were consumed.",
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
    name: "text_to_speech",
    description:
      "Convert text to high-quality spoken audio using ElevenLabs AI voices and save to audio file (.mp3). Set preview: true for request dry-run without spending tokens.",
    inputSchema: {
      type: "object",
      properties: {
        text: {
          type: "string",
          description: "The text spoken by the AI voice",
        },
        voice_id: {
          type: "string",
          description:
            "ElevenLabs Voice ID (e.g. 'ErXwobaYiN019PkySvjV', 'pNInz6obpgDQGcFmaJgB', '21m00Tcm4TlvDq8ikWAM'). Defaults to 'ErXwobaYiN019PkySvjV'.",
          default: "ErXwobaYiN019PkySvjV",
        },
        model_id: {
          type: "string",
          description:
            "Model ID ('eleven_turbo_v2_5', 'eleven_multilingual_v2', 'eleven_monolingual_v1'). Defaults to 'eleven_turbo_v2_5'.",
          default: "eleven_turbo_v2_5",
        },
        stability: {
          type: "number",
          description: "Voice stability (0.0 to 1.0). Defaults to 0.5.",
          default: 0.5,
        },
        similarity_boost: {
          type: "number",
          description: "Clarity / similarity boost (0.0 to 1.0). Defaults to 0.75.",
          default: 0.75,
        },
        style: {
          type: "number",
          description: "Exaggeration style strength (0.0 to 1.0). Defaults to 0.0.",
          default: 0.0,
        },
        filename: {
          type: "string",
          description: "Output filename (e.g. 'baron_voice.mp3').",
        },
        output_dir: {
          type: "string",
          description: "Target directory to save audio file to. Defaults to './assets/audio'.",
        },
        preview: {
          type: "boolean",
          description:
            "If true, returns a preview of the request payload and endpoint without sending an API request or burning credits.",
          default: false,
        },
      },
      required: ["text"],
    },
  },
  {
    name: "generate_sound_effect",
    description:
      "Generate custom sound effects from a text description using ElevenLabs Sound Generation model. Set preview: true for request dry-run without spending tokens.",
    inputSchema: {
      type: "object",
      properties: {
        prompt: {
          type: "string",
          description:
            "Text description of the desired sound effect (e.g., 'medieval fanfare trumpet cheer', 'sword parry metallic clashing')",
        },
        duration_seconds: {
          type: "number",
          description: "Duration of sound effect in seconds (0.5 to 22.0). Defaults to 2.0.",
          default: 2.0,
        },
        prompt_influence: {
          type: "number",
          description: "Influence of prompt on output (0.0 to 1.0). Defaults to 0.75.",
          default: 0.75,
        },
        filename: {
          type: "string",
          description: "Output filename (e.g. 'trumpet_fanfare.mp3').",
        },
        output_dir: {
          type: "string",
          description: "Target directory to save audio file to.",
        },
        preview: {
          type: "boolean",
          description:
            "If true, returns a preview of the request payload and endpoint without sending an API request or burning credits.",
          default: false,
        },
      },
      required: ["prompt"],
    },
  },
  {
    name: "list_voices",
    description:
      "Fetch a list of available ElevenLabs voices with voice IDs, categories, and descriptions. Set preview: true for request dry-run.",
    inputSchema: {
      type: "object",
      properties: {
        category: {
          type: "string",
          description: "Filter category ('premade', 'cloned', 'generated', 'all'). Defaults to 'all'.",
          default: "all",
        },
        preview: {
          type: "boolean",
          description:
            "If true, returns a preview of the request endpoint without sending an API request or burning credits.",
          default: false,
        },
      },
    },
  },
  {
    name: "get_user_usage",
    description:
      "Fetch ElevenLabs account character usage and subscription limits. Set preview: true for request dry-run.",
    inputSchema: {
      type: "object",
      properties: {
        preview: {
          type: "boolean",
          description:
            "If true, returns a preview of the request endpoint without sending an API request or burning credits.",
          default: false,
        },
      },
    },
  },
];

export function createServer(apiKey = ELEVENLABS_API_KEY) {
  const server = new Server(
    {
      name: "elevenlabs-mcp-server",
      version: "1.1.0",
    },
    {
      capabilities: {
        tools: {},
      },
    }
  );

  const elevenLabsApi = axios.create({
    baseURL: API_URL,
    headers: {
      "xi-api-key": apiKey || "",
      "Content-Type": "application/json",
    },
  });

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    return { tools: toolsDefinition };
  });

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args = {} } = request.params;

    const isPreview = shouldPreview(args);

    if (!isPreview && !apiKey) {
      return {
        isError: true,
        content: [
          {
            type: "text",
            text: "Error: ELEVENLABS_API_KEY environment variable is not set.",
          },
        ],
      };
    }

    try {
      if (name === "text_to_speech") {
        const voiceId = args.voice_id || "ErXwobaYiN019PkySvjV";
        const modelId = args.model_id || "eleven_turbo_v2_5";
        const payload = {
          text: args.text,
          model_id: modelId,
          voice_settings: {
            stability: args.stability ?? 0.5,
            similarity_boost: args.similarity_boost ?? 0.75,
            style: args.style ?? 0.0,
          },
        };
        const endpoint = `/text-to-speech/${voiceId}`;
        const targetDir = args.output_dir || path.resolve(process.cwd(), "assets/audio");
        const file = args.filename || `speech_${Date.now()}.mp3`;
        const targetPath = path.join(targetDir, file);

        if (isPreview) {
          return formatPreview({
            tool: name,
            method: "POST",
            endpoint,
            data: payload,
            expectedOutput: `Audio file (.mp3) saved to ${targetPath}`,
            apiKey,
          });
        }

        const response = await elevenLabsApi.post(endpoint, payload, { responseType: "arraybuffer" });

        if (!fs.existsSync(targetDir)) {
          fs.mkdirSync(targetDir, { recursive: true });
        }
        fs.writeFileSync(targetPath, Buffer.from(response.data));

        return {
          content: [
            {
              type: "text",
              text: `Successfully generated speech audio file saved to ${targetPath} (${response.data.byteLength} bytes)`,
            },
          ],
        };
      }

      if (name === "generate_sound_effect") {
        const payload = {
          text: args.prompt,
          duration_seconds: args.duration_seconds || 2.0,
          prompt_influence: args.prompt_influence || 0.75,
        };
        const endpoint = "/sound-generation";
        const targetDir = args.output_dir || path.resolve(process.cwd(), "assets/audio");
        const file = args.filename || `sfx_${Date.now()}.mp3`;
        const targetPath = path.join(targetDir, file);

        if (isPreview) {
          return formatPreview({
            tool: name,
            method: "POST",
            endpoint,
            data: payload,
            expectedOutput: `Sound effect file (.mp3) saved to ${targetPath}`,
            apiKey,
          });
        }

        const response = await elevenLabsApi.post(endpoint, payload, { responseType: "arraybuffer" });

        if (!fs.existsSync(targetDir)) {
          fs.mkdirSync(targetDir, { recursive: true });
        }
        fs.writeFileSync(targetPath, Buffer.from(response.data));

        return {
          content: [
            {
              type: "text",
              text: `Successfully generated sound effect file saved to ${targetPath} (${response.data.byteLength} bytes)`,
            },
          ],
        };
      }

      if (name === "list_voices") {
        const endpoint = "/voices";
        if (isPreview) {
          return formatPreview({
            tool: name,
            method: "GET",
            endpoint,
            data: { category_filter: args.category || "all" },
            expectedOutput: "JSON object containing list of voices matching category filter",
            apiKey,
          });
        }

        const response = await elevenLabsApi.get(endpoint);
        let voices = response.data.voices || [];

        if (args.category && args.category !== "all") {
          voices = voices.filter((v) => v.category === args.category);
        }

        const formatted = voices.map((v) => ({
          voice_id: v.voice_id,
          name: v.name,
          category: v.category,
          labels: v.labels,
          preview_url: v.preview_url,
        }));

        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({ count: formatted.length, voices: formatted }, null, 2),
            },
          ],
        };
      }

      if (name === "get_user_usage") {
        const endpoint = "/user/subscription";
        if (isPreview) {
          return formatPreview({
            tool: name,
            method: "GET",
            endpoint,
            expectedOutput: "JSON object containing user character usage and subscription limits",
            apiKey,
          });
        }

        const response = await elevenLabsApi.get(endpoint);
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(response.data, null, 2),
            },
          ],
        };
      }

      throw new Error(`Tool not found: ${name}`);
    } catch (error) {
      const errorMsg = error.response
        ? `HTTP ${error.response.status}: ${JSON.stringify(error.response.data)}`
        : error.message;
      return {
        isError: true,
        content: [
          {
            type: "text",
            text: `Error executing ${name}: ${errorMsg}`,
          },
        ],
      };
    }
  });

  return server;
}

// Stdio runner when executed directly
if (import.meta.url === `file://${process.argv[1]}`) {
  const server = createServer();
  const transport = new StdioServerTransport();
  server.connect(transport).then(() => {
    console.error("ElevenLabs MCP server running on stdio");
  }).catch((error) => {
    console.error("Fatal error running ElevenLabs MCP server:", error);
    process.exit(1);
  });
}
