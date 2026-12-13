import { createContext, useContext } from "react";
import type { Artifact, SharedItem } from "@otter/contracts/drive";
import type { Folder } from "./folders";

export interface DriveContextValue {
  /** The folder showing: the open document's, else the open one. */
  folder: Folder | null;
  folders: Folder[];
  /** Your folders are known. */
  foldersLoaded: boolean;
  /** Folders are known and there are none. */
  noFolder: boolean;
  /** The folder's active documents (the overview's and the counts'). */
  documents: Artifact[];
  documentsLoading: boolean;
  /** "Shared with me" is showing. */
  sharedView: boolean;
  /** What other people shared with you, archived documents included. */
  sharedItems: SharedItem[];
  /** What Shared with me lists. */
  sharedListed: SharedItem[];
  sharedLoading: boolean;
  openFolder: (folder: Folder) => void;
  openShared: () => void;
  narrow: boolean;
  /** The viewer has the window: the list hidden. */
  expanded: boolean;
  toggleExpanded: () => void;
  /** Nothing sits left of the main pane (its corner follows the panel's). */
  mainIsLeftmost: boolean;
}

export const DriveContext = createContext<DriveContextValue | null>(null);

export function useDrive(): DriveContextValue {
  const value = useContext(DriveContext);
  if (!value) throw new Error("useDrive() outside the drive window");
  return value;
}
