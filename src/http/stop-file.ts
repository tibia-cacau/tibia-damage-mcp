import { existsSync, rmSync } from 'node:fs';

/** How often the HTTP entry point looks for the stop file. */
export const STOP_FILE_CHECK_INTERVAL_MS = 3000;

/** File-system access used by the watcher (injected in tests). */
export interface StopFileSystem {
  readonly exists: (path: string) => boolean;
  readonly remove: (path: string) => void;
}

const NODE_FILE_SYSTEM: StopFileSystem = {
  exists: (path) => existsSync(path),
  remove: (path) => rmSync(path, { force: true }),
};

/**
 * Checks once for the stop file; when it is there, removes it and calls `onStop`.
 * Returns whether it stopped.
 *
 * Why a file: on the shared host each SSH session has its own process namespace, so
 * `stop.sh` cannot find this process with `ps` or `kill` it. The file system is shared,
 * and only the account owner can write in its home directory.
 */
export function checkStopFile(params: { readonly path: string; readonly onStop: () => void; readonly fileSystem?: StopFileSystem }): boolean {
  const fileSystem = params.fileSystem ?? NODE_FILE_SYSTEM;
  if (!fileSystem.exists(params.path)) return false;
  fileSystem.remove(params.path);
  params.onStop();
  return true;
}

/** Path of the stop file from `TIBIA_MCP_STOP_FILE`, or null when the feature is off. */
export function resolveStopFilePath(environment: NodeJS.ProcessEnv): string | null {
  const path = environment['TIBIA_MCP_STOP_FILE']?.trim();
  return path ? path : null;
}

/** Polls for the stop file until it appears; the timer never keeps the process alive. */
export function watchStopFile(params: { readonly path: string; readonly onStop: () => void }): () => void {
  const timer = setInterval(() => {
    if (checkStopFile(params)) clearInterval(timer);
  }, STOP_FILE_CHECK_INTERVAL_MS);
  timer.unref();
  return () => clearInterval(timer);
}
