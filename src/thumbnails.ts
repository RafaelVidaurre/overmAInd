const formats = new Set(["image/jpeg", "image/png", "image/webp"]);

/** Build a metadata-free still after the publication importer validates the raster. */
export async function createThumbnail(
  bytes: Buffer,
  mediaType: string,
): Promise<Buffer | undefined> {
  if (!formats.has(mediaType) || bytes.length > 20 * 1024 * 1024) return;
  try {
    const { default: sharp } = await import("sharp");
    return await sharp(bytes, { limitInputPixels: 24_000_000, pages: 1 })
      .rotate()
      .resize(192, 192, { fit: "inside", withoutEnlargement: true })
      .webp({ quality: 76 })
      .toBuffer();
  } catch {
    // Invalid or excessive input can still be downloaded as a file.
    return undefined;
  }
}
