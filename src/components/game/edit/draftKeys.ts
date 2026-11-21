/** Back-compat shim.
 *
 *  The draft key maps now live in the typed `draftRegistry` module. This file
 *  keeps the old import path working for existing callers and tests.
 */
export {
  DRAFT_FIELDS,
  DEFAULT_SECTION,
  AREA_FOR_SECTION,
  SECTION_DRAFT_KEYS,
  ALL_DRAFT_KEYS,
} from "./draftRegistry";
export type {
  DraftKey,
  EditAreaKey,
  DetailsSectionKey,
  MediaSectionKey,
  LaunchSectionKey,
  CompatibilitySectionKey,
  EditSectionKey,
} from "./draftRegistry";
