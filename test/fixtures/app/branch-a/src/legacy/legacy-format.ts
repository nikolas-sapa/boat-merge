// DEPRECATED v1 export path. Branch B removes this module (its last caller
// moved to the v2 reader). Branch A's tree still edits the header prefix
// string. The recorded merge resolution is: deletion wins. See DESIGN.md.

export function parseLegacyHeader(raw: string): string {
  const idx = raw.indexOf("::");
  return idx === -1 ? raw : raw.slice(0, idx);
}

// branch A (shout path metrics): header tag used by the legacy metrics page.
export const LEGACY_HEADER_TAG = "legacy-v1";


// branch A (shout path metrics): header tag used by the legacy metrics page.
export const LEGACY_HEADER_TAG = "legacy-v1";
