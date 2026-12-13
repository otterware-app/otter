import { polyfilled } from "@otter/mobile/polyfills";
import { Blob as ExpoBlob } from "expo-blob";

// The varys SDK hashes a Blob and its transport checks instanceof Blob before sending it.
if (typeof globalThis.Blob?.prototype.arrayBuffer !== "function") {
  globalThis.Blob = ExpoBlob as typeof Blob;
  polyfilled.push("Blob");
}
