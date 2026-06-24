/**
 * Thin wrapper around OpenAI's image generation endpoint.
 * Returns the generated image as base64 (always), regardless of model.
 *
 * Docs: https://platform.openai.com/docs/api-reference/images/create
 */

const ENDPOINT = 'https://api.openai.com/v1/images/generations';

const MIME_BY_FORMAT = {
  png: 'image/png',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
};

const EXT_BY_FORMAT = {
  png: 'png',
  jpeg: 'jpg',
  webp: 'webp',
};

/**
 * @param {object} opts
 * @param {string} opts.prompt                       Text prompt.
 * @param {string} [opts.size="auto"]                1024x1024 | 1536x1024 | 1024x1536 | auto
 * @param {string} [opts.quality="auto"]             low | medium | high | auto
 * @param {string} [opts.background="auto"]          transparent | opaque | auto  (gpt-image only)
 * @param {string} [opts.outputFormat="png"]         png | jpeg | webp            (gpt-image only)
 * @param {string} [opts.model]                      defaults to OPENAI_IMAGE_MODEL or "gpt-image-1"
 * @returns {Promise<{ b64: string, mime: string, ext: string, model: string, size: string, bytes: number }>}
 */
export async function generateImage({
  prompt,
  size = 'auto',
  quality = 'auto',
  background = 'auto',
  outputFormat = 'png',
  model = process.env.OPENAI_IMAGE_MODEL || 'gpt-image-1',
}) {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    throw new Error(
      'OPENAI_API_KEY is not set. Add it to the server environment (or a .env file for local testing).',
    );
  }
  if (!prompt || !prompt.trim()) {
    throw new Error('A non-empty "prompt" is required.');
  }

  const isGptImage = model.startsWith('gpt-image');
  const body = { model, prompt, n: 1 };

  if (size && size !== 'auto') body.size = size;
  if (quality && quality !== 'auto') body.quality = quality;

  if (isGptImage) {
    // gpt-image-1 always returns base64 — no response_format needed.
    if (background && background !== 'auto') body.background = background;
    if (outputFormat) body.output_format = outputFormat;
  } else {
    // dall-e-* needs an explicit base64 request.
    body.response_format = 'b64_json';
  }

  const res = await fetch(ENDPOINT, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    let detail = await res.text();
    try {
      detail = JSON.parse(detail)?.error?.message || detail;
    } catch {
      /* keep raw text */
    }
    throw new Error(`OpenAI API error ${res.status}: ${detail}`);
  }

  const json = await res.json();
  const item = json?.data?.[0];
  let b64 = item?.b64_json;

  // Fallback: some models/configs return a URL instead of base64.
  if (!b64 && item?.url) {
    const imgRes = await fetch(item.url);
    if (!imgRes.ok) throw new Error(`Failed to download image from ${item.url}`);
    b64 = Buffer.from(await imgRes.arrayBuffer()).toString('base64');
  }

  if (!b64) throw new Error('OpenAI returned no image data.');

  const fmt = isGptImage ? outputFormat : 'png';
  return {
    b64,
    mime: MIME_BY_FORMAT[fmt] || 'image/png',
    ext: EXT_BY_FORMAT[fmt] || 'png',
    model,
    size,
    bytes: Buffer.from(b64, 'base64').length,
  };
}
