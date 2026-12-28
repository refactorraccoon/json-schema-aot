import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { isInsideDirectory } from '../../src/rolldown/inputs.mjs';

describe('Rolldown input utilities', () => {
  it('handles Windows case and mixed separators without admitting sibling directories', () => {
    expect(
      isInsideDirectory(String.raw`C:\project\generated`, 'c:/project/generated/Configuration.mjs', path.win32),
    ).toBe(true);
    expect(isInsideDirectory(String.raw`C:\project\generated`, 'C:/project/generated-other/file.mjs', path.win32)).toBe(
      false,
    );
    expect(isInsideDirectory(String.raw`C:\project\generated`, 'D:/project/generated/file.mjs', path.win32)).toBe(
      false,
    );
    expect(isInsideDirectory(String.raw`C:\project\generated`, 'C:/project/generated/../file.mjs', path.win32)).toBe(
      false,
    );
  });

  it('excludes the directory itself, virtual IDs, and POSIX siblings', () => {
    expect(isInsideDirectory('/project/generated', '/project/generated/file.mjs', path.posix)).toBe(true);
    expect(isInsideDirectory('/project/generated', '/project/generated', path.posix)).toBe(false);
    expect(isInsideDirectory('/project/generated', '/project/generated-other/file.mjs', path.posix)).toBe(false);
    expect(isInsideDirectory('/project/generated', '\0virtual', path.posix)).toBe(false);
  });
});
