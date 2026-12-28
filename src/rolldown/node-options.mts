function parseArguments(arguments_: readonly string[]) {
  const execArgv: string[] = [];
  const conditions: string[] = [];
  // Inherit module-loading behavior, not arbitrary process/V8/debugging options.
  const paired = new Set(['--conditions', '-C', '--import', '--require', '-r', '--loader', '--experimental-loader']);
  const boolean = new Set([
    '--enable-source-maps',
    '--no-warnings',
    '--trace-warnings',
    '--trace-uncaught',
    '--preserve-symlinks',
    '--preserve-symlinks-main',
  ]);
  const invocation = new Set(['--input-type', '--eval', '-e', '--print', '-p']);
  for (let index = 0; index < arguments_.length; index++) {
    const argument = arguments_[index]!;
    const equals = argument.indexOf('=');
    const name = equals === -1 ? argument : argument.slice(0, equals);
    if (paired.has(name)) {
      let value: string;
      if (equals !== -1) {
        value = argument.slice(equals + 1);
        execArgv.push(argument);
      } else if (index + 1 < arguments_.length) {
        value = arguments_[++index]!;
        execArgv.push(argument, value);
      } else continue;
      if (name === '--conditions' || name === '-C') conditions.push(value);
    } else if (boolean.has(argument)) {
      execArgv.push(argument);
    } else if (invocation.has(argument)) {
      // An eval expression is an argument, not a flag to forward.
      index++;
    }
  }
  return { execArgv, conditions };
}

function environmentArguments(value: string): string[] {
  const result: string[] = [];
  let argument = '';
  let isQuoted = false;
  let hasArgument = false;
  // NODE_OPTIONS uses double quotes and backslash escapes inside quoted strings,
  // not shell quoting (single quotes remain literal).
  for (let index = 0; index < value.length; index++) {
    const character = value[index]!;
    if (character === '\\' && isQuoted) {
      if (++index === value.length) throw new Error('Invalid NODE_OPTIONS: trailing escape.');
      argument += value[index]!;
    } else if (character === '"') {
      isQuoted = !isQuoted;
      hasArgument = true;
    } else if (character === ' ' && !isQuoted) {
      if (hasArgument) result.push(argument);
      argument = '';
      hasArgument = false;
    } else {
      argument += character;
      hasArgument = true;
    }
  }
  if (isQuoted) throw new Error('Invalid NODE_OPTIONS: unterminated quoted string.');
  if (hasArgument) result.push(argument);
  return result;
}

export function workerExecArgv(arguments_: readonly string[]): string[] {
  return parseArguments(arguments_).execArgv;
}

/**
 * Use the same custom conditions for static authoring resolution and fresh workers.
 * NODE_OPTIONS is not included in process.execArgv; do not replay its preloads.
 */
export function authoringNodeOptions(arguments_: readonly string[], nodeOptions = '') {
  const environment = parseArguments(environmentArguments(nodeOptions));
  const invocation = parseArguments(arguments_);
  const conditions = [...new Set([...environment.conditions, ...invocation.conditions])];
  return {
    conditions,
    execArgv: [...invocation.execArgv, ...environment.conditions.map((condition) => `--conditions=${condition}`)],
  };
}
