// Presentation only: never infer durable cloud persistence from the absence of pending changes.
export function financeSyncPresentation(syncing: boolean, error: string | null | undefined, unsaved: boolean) {
  if (syncing) return {label: 'Syncing', description: 'Saving changes. Please wait.'};
  if (error) return {label: 'Save failed', description: 'Save needs attention. Review the warning before retrying.'};
  if (unsaved) return {label: 'Unsaved', description: 'Changes are pending. Select to sync.'};
  return {label: 'Up to date', description: 'No pending changes reported. Select to sync.'};
}
