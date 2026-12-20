// The file system's error for a transcript the agent removed after the store
// listed it.
export function isGone(error: unknown): boolean {
  return Error.isError(error) && 'code' in error && error.code === 'ENOENT';
}
