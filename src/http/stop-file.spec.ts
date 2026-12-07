import { describe, expect, it, vi } from 'vitest';
import { checkStopFile, resolveStopFilePath, type StopFileSystem } from './stop-file.js';

function fakeFileSystem(files: Set<string>): StopFileSystem {
  return { exists: (path) => files.has(path), remove: (path) => void files.delete(path) };
}

describe('stop file', () => {
  it('stops and removes the file when it exists', () => {
    const files = new Set(['/app/mcp.stop']);
    const onStop = vi.fn();

    const isStopped = checkStopFile({ path: '/app/mcp.stop', onStop, fileSystem: fakeFileSystem(files) });

    expect(isStopped).toBe(true);
    expect(onStop).toHaveBeenCalledOnce();
    expect(files.has('/app/mcp.stop')).toBe(false);
  });

  it('keeps running while the file does not exist', () => {
    const onStop = vi.fn();

    const isStopped = checkStopFile({ path: '/app/mcp.stop', onStop, fileSystem: fakeFileSystem(new Set()) });

    expect(isStopped).toBe(false);
    expect(onStop).not.toHaveBeenCalled();
  });

  it.each([
    [{}, null],
    [{ TIBIA_MCP_STOP_FILE: '  ' }, null],
    [{ TIBIA_MCP_STOP_FILE: ' /app/mcp.stop ' }, '/app/mcp.stop'],
  ])('reads the path from %o', (environment, expected) => {
    expect(resolveStopFilePath(environment)).toBe(expected);
  });
});
