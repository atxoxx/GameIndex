import { save } from "@tauri-apps/plugin-dialog";
import { invoke } from "@tauri-apps/api/core";
import { copyTextToClipboard } from "../utils/clipboard";
import {
  EXPORT_FORMATS,
  exportWithExtension,
  type ExportFormatId,
} from "./types";

export interface SaveExportOptions {
  filenameBase: string;
  format: ExportFormatId;
  content: string;
  /** Native save-dialog title. */
  title: string;
  /** Human label for the file-type filter, e.g. "CSV file". */
  fileTypeLabel: string;
}

export interface SaveExportResult {
  saved: boolean;
  /** Final file name (base + extension) whether or not the dialog was used. */
  name: string;
  path?: string;
}

/**
 * One save flow for every text export: native dialog → `save_text_file`.
 * Returns `saved: false` when the user cancels instead of throwing.
 */
export async function saveExportFile(
  options: SaveExportOptions,
): Promise<SaveExportResult> {
  const spec = EXPORT_FORMATS[options.format];
  const name = exportWithExtension(options.filenameBase, options.format);
  const filePath = await save({
    title: options.title,
    defaultPath: name,
    filters: [{ name: options.fileTypeLabel, extensions: [spec.extension] }],
  });
  if (!filePath) return { saved: false, name };
  await invoke("save_text_file", { filePath, contents: options.content });
  return { saved: true, name, path: filePath };
}

export async function copyExportContent(content: string): Promise<boolean> {
  return copyTextToClipboard(content);
}
