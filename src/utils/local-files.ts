/**
 * Whether tools may read files by path. Only over stdio does the server share a
 * disk with the caller; on a network transport a path never names the caller's
 * file. Off unless the stdio entry point turns it on.
 */

let allowed = false;

export function allowLocalFiles(on: boolean): void {
  allowed = on;
}

export function localFilesAllowed(): boolean {
  return allowed;
}
