import { native, type PastedImage } from "@otter/mobile/native";

const HEIF = /^image\/hei[cf]/i;
const HEIF_NAME = /\.hei[cf]$/i;
// ChatImages.swift writes them there, named by a UUID.
const TEMPORARY =
  /^file:\/\/\/(?:[^/]+\/)*tmp\/Pasted\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.[a-z0-9]+$/i;

/**
 * A picked photo or file as agents take it: a HEIC or HEIF image made a JPEG (or PNG) in the
 * app's temporary folder, anything else as it came, and as it came where that fails or in an
 * app built before it.
 */
export async function agentImage<F extends PastedImage>(file: F): Promise<F> {
  if (!native.attachableImage || !(HEIF.test(file.type) || HEIF_NAME.test(file.name))) return file;
  try {
    const image = await native.attachableImage(file.uri);
    const ext = image.name.slice(image.name.lastIndexOf("."));
    const base = file.name.replace(HEIF_NAME, "") || "Photo";
    return { ...file, ...image, name: `${base}${ext}` };
  } catch {
    return file;
  }
}

/** Deletes a pasted or converted image the app made for the composer, once it's done with it. */
export function discardTemporaryImage(uri: string): void {
  if (!TEMPORARY.test(uri) || uri.split("/").some((part) => part === ".." || part === ".")) return;
  try {
    // Only delete through the native guard that checks ChatImages' canonical temporary directory.
    native.discardPastedImage?.(uri);
  } catch {}
}
