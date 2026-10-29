/** A code file of an older version that is gone after an update: reload to the new version (true if reloading). */
export function reloadIfStale(error: unknown): boolean {
  const msg = String((error as Error)?.message ?? error ?? '');
  if (!/valid JavaScript MIME type|Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module/i.test(msg)) return false;
  return (window as { __infotypeReload?: () => boolean }).__infotypeReload?.() ?? false;
}
