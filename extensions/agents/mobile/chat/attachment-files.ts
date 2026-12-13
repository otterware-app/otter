import type { AttachmentFiles, PickedFile } from "../../client/chat-attachments.ts";
import { MAX_ATTACHMENTS } from "../../client/chat-attachments.ts";
import { agentImage, discardTemporaryImage } from "./chat-images.ts";
import { fileBytes } from "@otter/mobile/file-bytes";
import { imageThumbnail } from "@otter/mobile/image-thumbnail";
import { native } from "@otter/mobile/native";
import { CameraView } from "expo-camera";
import * as Clipboard from "expo-clipboard";
import * as DocumentPicker from "expo-document-picker";
import * as ImagePicker from "expo-image-picker";

/** A file the phone handed the composer: a `file://` URL, or a pasted image's `data:` URL in an app built before `pasteboardImages`. */
export type PhoneFile = PickedFile & { uri: string };

// VisionKit requires a camera on iPhone. CameraView.isAvailableAsync only exists on web.
export const cameraAvailable = CameraView.isDocumentScannerAvailable;

const base64Bytes = (base64: string) => Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));

/**
 * What `useChatAttachments` asks of the phone: a file's bytes, an image's picture while it's in
 * the composer, the small one its message keeps, and deleting the images it made once done.
 */
export const phoneFiles: AttachmentFiles<PhoneFile> = {
  bytes: (file) =>
    file.uri.startsWith("data:")
      ? Promise.resolve(base64Bytes(file.uri.slice(file.uri.indexOf(",") + 1)))
      : fileBytes(file.uri),
  preview: (file) => file.uri,
  thumbnail: imageThumbnail,
  discard: (file) => discardTemporaryImage(file.uri),
};

const photo = (asset: ImagePicker.ImagePickerAsset): PhoneFile => ({
  uri: asset.uri,
  name: asset.fileName ?? "Photo.jpg",
  type: asset.mimeType ?? "image/jpeg",
  size: asset.fileSize ?? 0,
});

/** Photos from the library, as JPEG where they're HEIC (agents take GIF, JPEG, PNG and WebP). */
export async function pickPhotos(room: number): Promise<PhoneFile[]> {
  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ["images"],
    allowsMultipleSelection: true,
    selectionLimit: Math.max(1, Math.min(room, MAX_ATTACHMENTS)),
    preferredAssetRepresentationMode:
      ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Compatible,
  });
  return result.canceled ? [] : Promise.all(result.assets.map((a) => agentImage(photo(a))));
}

export async function takePhoto(): Promise<PhoneFile[]> {
  const result = await ImagePicker.launchCameraAsync({ mediaTypes: ["images"], quality: 0.85 });
  return result.canceled
    ? []
    : Promise.all(result.assets.map((a) => agentImage({ ...photo(a), name: "Photo.jpg" })));
}

/** Files, with HEIC and HEIF photos made JPEG. */
export async function pickDocuments(): Promise<PhoneFile[]> {
  const result = await DocumentPicker.getDocumentAsync({
    multiple: true,
    copyToCacheDirectory: true,
  });
  return result.canceled
    ? []
    : Promise.all(
        result.assets.map((a) =>
          agentImage({
            uri: a.uri,
            name: a.name,
            type: a.mimeType ?? "application/octet-stream",
            size: a.size ?? 0,
          }),
        ),
      );
}

/** The images on the clipboard, asking to paste them. */
export async function pastedImage(): Promise<PhoneFile[]> {
  const images = native.pasteboardImages ? await native.pasteboardImages() : await clipboardImage();
  if (images.length === 0) throw new Error("There's no image on the clipboard to paste.");
  return images;
}

async function clipboardImage(): Promise<PhoneFile[]> {
  const image = await Clipboard.getImageAsync({ format: "jpeg", jpegQuality: 0.85 });
  if (!image) return [];
  const base64 = image.data.slice(image.data.indexOf(",") + 1);
  return [
    {
      uri: image.data,
      name: "Pasted image.jpg",
      type: "image/jpeg",
      size: Math.floor((base64.length * 3) / 4),
    },
  ];
}
