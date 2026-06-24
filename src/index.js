#!/usr/bin/env node
/**
 * gpt-mcp — a local MCP server that exposes OpenAI image generation.
 *
 * Two tools, on purpose, so you can compare the two return styles:
 *   1. generate_image_to_file  -> saves a PNG to disk, returns the file path
 *   2. generate_image_bytes    -> returns the raw image inline (base64 image block)
 *
 * Runs over stdio. IMPORTANT: never write to stdout (that's the protocol
 * channel) — all logging goes to stderr via console.error.
 */
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

import { generateImage } from './openai.js';

const SERVER_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// ---- shared input fields -------------------------------------------------
const commonImageFields = {
  prompt: z.string().min(1).describe('What to draw. Be specific about style, colors, composition.'),
  size: z
    .enum(['1024x1024', '1536x1024', '1024x1536', 'auto'])
    .optional()
    .describe('Image size. Square / landscape / portrait / auto. Default: auto.'),
  quality: z
    .enum(['low', 'medium', 'high', 'auto'])
    .optional()
    .describe('Render quality (higher costs more). Default: auto.'),
  background: z
    .enum(['transparent', 'opaque', 'auto'])
    .optional()
    .describe('Use "transparent" for logos/icons (PNG/WebP only). Default: auto.'),
  output_format: z
    .enum(['png', 'webp', 'jpeg'])
    .optional()
    .describe('File format. Default: png.'),
};

// ---- helpers -------------------------------------------------------------
function slugify(text) {
  return (
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '')
      .slice(0, 40) || 'image'
  );
}

function resolveOutputDir(dir) {
  const base = dir || process.env.GPT_MCP_OUTPUT_DIR || path.join(SERVER_ROOT, 'generated-images');
  return path.isAbsolute(base) ? base : path.resolve(process.cwd(), base);
}

function errorResult(err) {
  console.error('[gpt-mcp] error:', err);
  return {
    isError: true,
    content: [{ type: 'text', text: `Error: ${err?.message || String(err)}` }],
  };
}

// ---- server --------------------------------------------------------------
const server = new McpServer({ name: 'gpt-mcp', version: '1.0.0' });

server.registerTool(
  'generate_image_to_file',
  {
    title: 'Generate image → save to file',
    description:
      'Generate an image with OpenAI and SAVE it as a file on disk. Returns the absolute file ' +
      'path (no image bytes are sent back through the model context). Best for real, full-resolution ' +
      'assets — lossless and cheap on context. Optionally set output_dir/filename.',
    inputSchema: {
      ...commonImageFields,
      filename: z
        .string()
        .optional()
        .describe('File name without extension. Default: a slug of the prompt + timestamp.'),
      output_dir: z
        .string()
        .optional()
        .describe('Folder to save into (absolute recommended). Default: GPT_MCP_OUTPUT_DIR or ./generated-images.'),
    },
  },
  async ({ prompt, size, quality, background, output_format, filename, output_dir }) => {
    try {
      const img = await generateImage({
        prompt,
        size,
        quality,
        background,
        outputFormat: output_format,
      });

      const dir = resolveOutputDir(output_dir);
      fs.mkdirSync(dir, { recursive: true });

      const base = filename ? filename.replace(/\.[a-z0-9]+$/i, '') : `${slugify(prompt)}-${Date.now()}`;
      const absPath = path.join(dir, `${base}.${img.ext}`);
      fs.writeFileSync(absPath, Buffer.from(img.b64, 'base64'));

      console.error(`[gpt-mcp] saved ${img.bytes} bytes -> ${absPath}`);
      return {
        content: [
          {
            type: 'text',
            text:
              `Saved image to:\n${absPath}\n\n` +
              `model: ${img.model} · size: ${img.size} · format: ${img.ext} · ${img.bytes.toLocaleString()} bytes`,
          },
        ],
      };
    } catch (err) {
      return errorResult(err);
    }
  },
);

server.registerTool(
  'generate_image_bytes',
  {
    title: 'Generate image → return bytes',
    description:
      'Generate an image with OpenAI and RETURN it inline as a base64 image block (no file is written). ' +
      'The image is viewable directly in the conversation. Note: large/full-res images are heavy to pass ' +
      'this way — best for small previews/icons. To persist a returned image, the assistant should re-save it.',
    inputSchema: { ...commonImageFields },
  },
  async ({ prompt, size, quality, background, output_format }) => {
    try {
      const img = await generateImage({
        prompt,
        size,
        quality,
        background,
        outputFormat: output_format,
      });

      console.error(`[gpt-mcp] returning ${img.bytes} bytes inline (${img.mime})`);
      return {
        content: [
          { type: 'image', data: img.b64, mimeType: img.mime },
          {
            type: 'text',
            text: `model: ${img.model} · size: ${img.size} · ${(img.bytes / 1024).toFixed(0)} KB (returned inline as base64)`,
          },
        ],
      };
    } catch (err) {
      return errorResult(err);
    }
  },
);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error('[gpt-mcp] ready on stdio — tools: generate_image_to_file, generate_image_bytes');
}

main().catch(err => {
  console.error('[gpt-mcp] fatal:', err);
  process.exit(1);
});
