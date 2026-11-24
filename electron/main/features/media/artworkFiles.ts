/**
 * Backend entry point for the shared artwork-derivative naming rules.
 *
 * The pure decision lives in `src/utils/artworkDerivatives.ts` so the renderer
 * URL helper and the Electron store cannot disagree about format support
 * (notably ICO/AVIF, which `nativeImage` cannot reliably decode).
 */
export {
  artworkThumbExtension,
  artworkThumbFileName,
  artworkThumbMetaFileName,
  artworkThumbPrefix,
  generatedArtworkSourceStem,
  isGeneratedArtworkFile,
  supportsArtworkDerivative,
} from "../../../../src/utils/artworkDerivatives";
