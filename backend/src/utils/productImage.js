const MAX_IMAGE_BYTES = 1_000_000;
const WEBP_DATA_URL = /^data:image\/webp;base64,([A-Za-z0-9+/]+={0,2})$/;

function isEmbeddedProductImage(value) {
  return typeof value === 'string' && value.startsWith('data:image/webp;base64,');
}

function normalizeProductImage(value) {
  if (typeof value !== 'string' || value.trim() === '') return null;
  const image = value.trim();
  if (!image.startsWith('data:')) return image;

  const match = WEBP_DATA_URL.exec(image);
  if (!match) throw new Error('Envie uma imagem WebP válida');

  const bytes = Buffer.from(match[1], 'base64');
  if (
    bytes.length > MAX_IMAGE_BYTES
    || bytes.toString('base64') !== match[1]
    || bytes.length < 12
    || bytes.toString('ascii', 0, 4) !== 'RIFF'
    || bytes.toString('ascii', 8, 12) !== 'WEBP'
  ) {
    throw new Error('A imagem é inválida ou ultrapassa o limite de 1 MB');
  }

  return image;
}

function productImageBytes(value) {
  if (!isEmbeddedProductImage(value)) return null;
  const match = WEBP_DATA_URL.exec(value);
  if (!match) return null;
  return Buffer.from(match[1], 'base64');
}

module.exports = { MAX_IMAGE_BYTES, isEmbeddedProductImage, normalizeProductImage, productImageBytes };
