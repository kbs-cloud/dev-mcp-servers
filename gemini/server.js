import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import axios from "axios";
import fs from "fs";
import path from "path";

const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const API_URL = "https://generativelanguage.googleapis.com/v1beta";

const MIME_BY_EXT = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

function guessMimeType(filePath) {
  return MIME_BY_EXT[path.extname(filePath).toLowerCase()] || "image/png";
}

export function shouldPreview(args = {}) {
  const envVal = (process.env.REQUEST_PREVIEW || process.env.DRY_RUN || process.env.PREVIEW_MODE || "").toLowerCase();
  return Boolean(args.preview || envVal === "true" || envVal === "1" || envVal === "yes");
}

export function formatPreview({ tool, method, endpoint, headers = {}, data = null, expectedOutput = null, apiKey = GEMINI_API_KEY }) {
  const redactedApiKey = apiKey ? "[CONFIGURED]" : "[NOT SET]";
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify(
          {
            preview: true,
            service: "gemini",
            tool,
            method,
            url: `${API_URL}${endpoint}`,
            headers: {
              "x-goog-api-key": redactedApiKey,
              "Content-Type": "application/json",
              ...headers,
            },
            payload: data,
            expected_output: expectedOutput,
            note: "Request preview mode active. No API request was sent to Gemini and no credits were consumed.",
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
    name: "generate_image",
    description:
      "Generate an image from a text prompt using Google's Gemini image generation model (also known as 'nano banana'), or edit/compose one or more existing local images by supplying input_image_paths alongside the prompt. Saves the resulting image to a file. This is the primary image-generation tool of this server and should be preferred whenever the user asks for AI-generated or AI-edited images. Set preview: true for a request dry-run without spending tokens.",
    inputSchema: {
      type: "object",
      properties: {
        prompt: {
          type: "string",
          description:
            "Text description of the image to generate, or the edit/composition instructions when input_image_paths is provided (e.g. 'a watercolor painting of a fox in a forest', 'remove the background and add a sunset').",
        },
        input_image_paths: {
          type: "array",
          items: { type: "string" },
          description:
            "Optional list of local file paths to existing images to use as input for editing, restyling, or composing (multi-image blending). Omit for pure text-to-image generation.",
        },
        model: {
          type: "string",
          description:
            "Gemini model to use for image generation. Defaults to 'gemini-2.5-flash-image'.",
          default: "gemini-2.5-flash-image",
        },
        filename: {
          type: "string",
          description: "Output filename (e.g. 'fox_watercolor.png').",
        },
        output_dir: {
          type: "string",
          description: "Target directory to save the image file to. Defaults to './assets/images'.",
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
    name: "generate_text",
    description:
      "Generate text content from a prompt using a Gemini language model. Set preview: true for a request dry-run without spending tokens.",
    inputSchema: {
      type: "object",
      properties: {
        prompt: {
          type: "string",
          description: "The text prompt to send to the model.",
        },
        model: {
          type: "string",
          description: "Gemini model to use. Defaults to 'gemini-2.5-flash'.",
          default: "gemini-2.5-flash",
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
    name: "list_models",
    description:
      "Fetch a list of available Gemini models and their supported generation methods. Set preview: true for a request dry-run.",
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

export function createServer(apiKey = GEMINI_API_KEY) {
  const server = new Server(
    {
      name: "gemini-mcp-server",
      version: "1.0.0",
    },
    {
      capabilities: {
        tools: {},
      },
    }
  );

  const geminiApi = axios.create({
    baseURL: API_URL,
    headers: {
      "x-goog-api-key": apiKey || "",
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
            text: "Error: GEMINI_API_KEY environment variable is not set.",
          },
        ],
      };
    }

    try {
      if (name === "generate_image") {
        const model = args.model || "gemini-2.5-flash-image";
        const parts = [{ text: args.prompt }];

        const inputPaths = args.input_image_paths || [];
        for (const inputPath of inputPaths) {
          if (!isPreview) {
            const resolvedPath = path.resolve(inputPath);
            const bytes = fs.readFileSync(resolvedPath);
            parts.push({
              inlineData: {
                mimeType: guessMimeType(resolvedPath),
                data: bytes.toString("base64"),
              },
            });
          } else {
            parts.push({
              inlineData: {
                mimeType: guessMimeType(inputPath),
                data: `[base64 contents of ${inputPath}]`,
              },
            });
          }
        }

        const payload = {
          contents: [{ role: "user", parts }],
        };
        const endpoint = `/models/${model}:generateContent`;
        const targetDir = args.output_dir || path.resolve(process.cwd(), "assets/images");
        const file = args.filename || `image_${Date.now()}.png`;
        const targetPath = path.join(targetDir, file);

        if (isPreview) {
          return formatPreview({
            tool: name,
            method: "POST",
            endpoint,
            data: payload,
            expectedOutput: `Image file saved to ${targetPath}`,
            apiKey,
          });
        }

        const response = await geminiApi.post(endpoint, payload);

        const responseParts = response.data?.candidates?.[0]?.content?.parts || [];
        const imagePart = responseParts.find((p) => p.inlineData?.data);

        if (!imagePart) {
          const textPart = responseParts.find((p) => p.text);
          throw new Error(
            textPart
              ? `Model did not return an image. Response text: ${textPart.text}`
              : "Model did not return an image."
          );
        }

        if (!fs.existsSync(targetDir)) {
          fs.mkdirSync(targetDir, { recursive: true });
        }
        const imageBuffer = Buffer.from(imagePart.inlineData.data, "base64");
        fs.writeFileSync(targetPath, imageBuffer);

        return {
          content: [
            {
              type: "text",
              text: `Successfully generated image saved to ${targetPath} (${imageBuffer.byteLength} bytes)`,
            },
          ],
        };
      }

      if (name === "generate_text") {
        const model = args.model || "gemini-2.5-flash";
        const payload = {
          contents: [{ role: "user", parts: [{ text: args.prompt }] }],
        };
        const endpoint = `/models/${model}:generateContent`;

        if (isPreview) {
          return formatPreview({
            tool: name,
            method: "POST",
            endpoint,
            data: payload,
            expectedOutput: "JSON object containing generated text content",
            apiKey,
          });
        }

        const response = await geminiApi.post(endpoint, payload);
        const text = response.data?.candidates?.[0]?.content?.parts?.map((p) => p.text).join("") || "";

        return {
          content: [
            {
              type: "text",
              text,
            },
          ],
        };
      }

      if (name === "list_models") {
        const endpoint = "/models";
        if (isPreview) {
          return formatPreview({
            tool: name,
            method: "GET",
            endpoint,
            expectedOutput: "JSON object containing list of available Gemini models",
            apiKey,
          });
        }

        const response = await geminiApi.get(endpoint);
        const models = (response.data.models || []).map((m) => ({
          name: m.name,
          displayName: m.displayName,
          description: m.description,
          supportedGenerationMethods: m.supportedGenerationMethods,
        }));

        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({ count: models.length, models }, null, 2),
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
    console.error("Gemini MCP server running on stdio");
  }).catch((error) => {
    console.error("Fatal error running Gemini MCP server:", error);
    process.exit(1);
  });
}
