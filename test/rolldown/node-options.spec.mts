import { describe, expect, it } from 'vitest';

import { authoringNodeOptions, workerExecArgv } from '../../src/rolldown/node-options.mjs';

describe('worker Node arguments', () => {
  it('removes invocation-only flags while retaining module resolution and loader flags', () => {
    expect(
      workerExecArgv([
        '--input-type=module',
        '--eval',
        'source()',
        '--input-type',
        'module',
        '-p',
        'expression',
        '--print=expression',
        '--check',
        '-i',
        '--conditions=development',
        '--import',
        './loader.mjs',
        '--enable-source-maps',
      ]),
    ).toEqual(['--conditions=development', '--import', './loader.mjs', '--enable-source-maps']);
  });

  it('inherits only worker-compatible loading and diagnostic options', () => {
    expect(
      workerExecArgv([
        '--max-old-space-size=256',
        '--max-old-space-size',
        '256',
        '--cpu-prof',
        '--cpu-prof-dir',
        '/tmp/profile',
        '--inspect=0',
        '--eval',
        '--conditions=not-an-option',
        '--conditions',
        'development',
        '-C',
        'test',
        '--import=./loader.mjs',
        '-r',
        './setup.cjs',
        '--experimental-loader',
        './hooks.mjs',
        '--no-warnings',
        '--trace-warnings',
        '--preserve-symlinks',
      ]),
    ).toEqual([
      '--conditions',
      'development',
      '-C',
      'test',
      '--import=./loader.mjs',
      '-r',
      './setup.cjs',
      '--experimental-loader',
      './hooks.mjs',
      '--no-warnings',
      '--trace-warnings',
      '--preserve-symlinks',
    ]);
  });
});

describe('authoring Node conditions', () => {
  it('combines repeated CLI and environment conditions without replaying environment preloads', () => {
    const policy = authoringNodeOptions(
      ['--conditions=first', '-C', 'second', '--conditions', 'first', '--eval', '--conditions=ignored'],
      '--import "./a loader.mjs" --conditions=environment --conditions="quoted condition"',
    );
    expect(policy.conditions).toEqual(['environment', 'quoted condition', 'first', 'second']);
    expect(policy.execArgv).toEqual([
      '--conditions=first',
      '-C',
      'second',
      '--conditions',
      'first',
      '--conditions=environment',
      '--conditions=quoted condition',
    ]);
  });

  it('uses Node quoting rules, retaining escapes, literal single quotes, and empty conditions', () => {
    const policy = authoringNodeOptions([], String.raw`--conditions="a\"b" -C 'literal' --conditions ""`);
    expect(policy.conditions).toEqual(['a"b', "'literal'", '']);
    expect(policy.execArgv).toEqual(['--conditions=a"b', "--conditions='literal'", '--conditions=']);
  });

  it('does not treat preload operands or eval text as conditions', () => {
    expect(
      authoringNodeOptions(['--import', '--conditions=operand', '--eval=--conditions=expression']).conditions,
    ).toEqual([]);
  });

  it.each(['--conditions="unfinished', '--conditions="trailing\\'])(
    'rejects malformed environment quoting (%s)',
    (value) => {
      expect(() => authoringNodeOptions([], value)).toThrow('Invalid NODE_OPTIONS');
    },
  );
});
