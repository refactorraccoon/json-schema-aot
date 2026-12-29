import { Ajv2020 } from 'ajv/dist/2020.js';
import standaloneCode from 'ajv/dist/standalone/index.js';
import formats from 'ajv-formats';
import { compile } from 'json-schema-to-typescript';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'rolldown';

import { assertSafeDirectories } from './directories.mjs';
import { DirectoryRecoveryError, replaceDirectory } from './replace-directory.mjs';
import { createWorkDirectory, publishFromSystemTemp } from './temporary-directory.mjs';
import { validatorDeclarationSource, validatorModuleSource } from './validator-source.mjs';

const require = createRequire(import.meta.url);

type JsonValue = null | string | number | boolean | JsonValue[] | JsonObject;

interface JsonObject {
  [key: string]: JsonValue;
}

/**
 * Build-time output locations and policies. Only one writer may own an output directory.
 */
export interface GenerateOptions {
  outputDirectory: string | URL;
  temporaryDirectory?: string | URL;
  fileNames?: Record<string, string>;
  jsonDirectory?: string;
  validateDefaults?: boolean;
}

function isObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Check schema keywords without interpreting defaults, examples, or other literal data as schemas.
 */
function assertLocalReferences(schema: JsonValue | undefined, name: string): void {
  if (!isObject(schema)) return;
  const ref = schema.$ref;
  if (typeof ref === 'string' && ref !== '' && !ref.startsWith('#'))
    throw new Error(`Unsupported $ref in ${name}: ${JSON.stringify(ref)}. Use a fragment within the same schema.`);

  for (const keyword of ['$defs', 'definitions', 'properties', 'patternProperties', 'dependentSchemas', 'dependencies']) {
    const schemas = schema[keyword];
    if (isObject(schemas)) for (const child of Object.values(schemas)) assertLocalReferences(child, name);
  }
  for (const keyword of ['prefixItems', 'allOf', 'anyOf', 'oneOf']) {
    const schemas = schema[keyword];
    if (Array.isArray(schemas)) for (const child of schemas) assertLocalReferences(child, name);
  }
  for (const keyword of [
    'items',
    'additionalProperties',
    'unevaluatedItems',
    'unevaluatedProperties',
    'contains',
    'contentSchema',
    'propertyNames',
    'not',
    'if',
    'then',
    'else',
  ])
    assertLocalReferences(schema[keyword], name);
}

/**
 * Check authored defaults without applying them. Walk properties/items only,
 * never interpreting examples or default data as additional schemas.
 */
function validateCreationDefaults(schema: JsonValue | undefined, location: string, ajv: Ajv2020): void {
  if (!isObject(schema)) return;
  if (Object.hasOwn(schema, 'default')) {
    const validator = ajv.compile(schema);
    if (!validator(structuredClone(schema.default))) throw new Error(`Invalid creation default at ${location}`);
  }
  const properties = isObject(schema.properties) ? schema.properties : {};
  for (const [name, property] of Object.entries(properties))
    validateCreationDefaults(property, `${location}/properties/${name}`, ajv);
  if (schema.items) validateCreationDefaults(schema.items, `${location}/items`, ajv);
}

/**
 * The declaration generator treats annotation-only schemas as objects. Preserve
 * opaque values as unknown without adding generator keywords to portable schemas.
 */
function declarationSchema(schema: JsonValue): JsonObject {
  if (typeof schema === 'boolean') return { tsType: schema ? 'unknown' : 'never' };
  if (!isObject(schema)) throw new Error('Expected an object or boolean schema');
  const result = structuredClone(schema);
  if (Object.keys(result).every((key) => ['description', 'examples', 'default'].includes(key)))
    result.tsType = 'unknown';
  if (isObject(result.properties))
    result.properties = Object.fromEntries(
      Object.entries(result.properties).map(([name, property]) => [name, declarationSchema(property)]),
    );
  if (result.items) result.items = declarationSchema(result.items);
  return result;
}

/**
 * Copy JSON values without silently converting unsupported values. TypeBox's
 * symbol-keyed authoring metadata is excluded; string-keyed values must be portable.
 */
function portable(value: unknown, ancestors = new Set<object>()): JsonValue {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value !== 'object' || ancestors.has(value))
    throw new Error('Schema contains a nonportable value or cycle');
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== null && prototype !== Object.prototype && !Array.isArray(value))
    throw new Error('Schema contains a nonportable object');
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      if (Object.keys(value).length !== value.length) throw new Error('Schema contains a nonportable array');
      return Array.from(value, (item) => portable(item, ancestors));
    }
    return Object.fromEntries(
      Object.entries(Object.getOwnPropertyDescriptors(value)).map(([key, descriptor]) => {
        if (!descriptor.enumerable || !Object.hasOwn(descriptor, 'value'))
          throw new Error('Schema contains a nonportable property');
        return [key, portable(descriptor.value, ancestors)];
      }),
    );
  } finally {
    ancestors.delete(value);
  }
}

/**
 * Prepare artifacts completely before replacing the working generated directory.
 */
export async function generateArtifacts(
  contracts: Record<string, object | boolean>,
  {
    outputDirectory,
    temporaryDirectory,
    fileNames = {},
    jsonDirectory = 'json-schemas',
    validateDefaults = false,
  }: GenerateOptions,
): Promise<void> {
  if (jsonDirectory !== '.' && !/^[\w-]+$/.test(jsonDirectory))
    throw new Error('JSON directory must be a single relative directory name');
  const output = outputDirectory instanceof URL ? fileURLToPath(outputDirectory) : path.resolve(outputDirectory);
  const temporary = temporaryDirectory instanceof URL ? fileURLToPath(temporaryDirectory) : temporaryDirectory;
  const work = await createWorkDirectory(temporary);
  const prepared = path.join(work, 'prepared');
  const backup = path.join(work, 'previous');
  const standalone = path.join(work, 'standalone.mjs');
  const entry = path.join(work, 'validator.mjs');
  let isPreserveWork = false;
  try {
    if (temporary === undefined) await assertSafeDirectories(output, work, []);
    await mkdir(path.join(prepared, jsonDirectory), { recursive: true });
    const entries = Object.entries(contracts).map(([name, authored]) => {
      const schema = portable(authored);
      if (typeof schema !== 'boolean' && !isObject(schema)) throw new Error(`Expected a JSON Schema: ${name}`);
      if (typeof schema !== 'boolean' && schema.$async) throw new Error('Async schemas are unsupported');
      assertLocalReferences(schema, name);
      return [name, schema] as const;
    });
    await writeFile(entry, validatorModuleSource);
    const usedFiles = new Set();
    for (const [name, schema] of entries) {
      const fileName = fileNames[name] ?? name;
      if (!/^[A-Z][A-Za-z0-9]*$/.test(name) || /\d[a-z]/.test(name))
        throw new Error(`Schema export names must be PascalCase type names: ${name}`);
      if (!/^[\w-]+$/.test(fileName)) throw new Error(`Invalid artifact file name: ${fileName}`);
      if (usedFiles.has(fileName)) throw new Error(`Duplicate artifact file name: ${fileName}`);
      usedFiles.add(fileName);
      // Register only the current document so no reference can resolve to another export.
      const ajv = new Ajv2020({
        strict: true,
        allErrors: true,
        coerceTypes: false,
        useDefaults: false,
        removeAdditional: false,
        code: { source: true, esm: true },
      });
      formats.default(ajv);
      ajv.addSchema(schema, name);
      if (validateDefaults) validateCreationDefaults(schema, name, ajv);
      await writeFile(standalone, standaloneCode.default(ajv, { validateSchema: name }));
      await build({
        input: entry,
        plugins: [
          {
            name: 'resolve-generator-helpers',
            resolveId(id) {
              if (/^ajv(?:-formats)?\//.test(id)) return require.resolve(id);
              return;
            },
          },
        ],
        onwarn(warning, defaultHandler) {
          if (warning.code === 'UNRESOLVED_IMPORT') throw new Error(warning.message);
          defaultHandler(warning);
        },
        output: { file: path.join(prepared, `${fileName}.mjs`), format: 'esm' },
      });
      const declarations = await compile({ ...declarationSchema(schema), title: name }, name, {
        bannerComment: '// Generated from authored schemas. Do not edit.',
        $refOptions: { resolve: { external: false } },
        unknownAny: true,
        // Open records must not acquire declaration-only arbitrary property limits.
        additionalProperties: true,
        enableConstEnums: false,
      });
      await writeFile(path.join(prepared, `${fileName}.d.mts`), validatorDeclarationSource(declarations, name));
      await writeFile(
        path.join(prepared, jsonDirectory, `${fileName}.json`),
        `${JSON.stringify(typeof schema === 'boolean' ? schema : { $schema: 'https://json-schema.org/draft/2020-12/schema', ...schema }, undefined, 2)}\n`,
      );
    }
    const paths = { prepared, output, backup };
    if (temporary === undefined) {
      await mkdir(path.dirname(output), { recursive: true });
      await assertSafeDirectories(output, work, []);
      await publishFromSystemTemp(paths, replaceDirectory);
    } else {
      await replaceDirectory(paths);
    }
  } catch (error) {
    isPreserveWork = error instanceof DirectoryRecoveryError && error.backup === backup;
    throw error;
  } finally {
    if (!isPreserveWork) await rm(work, { recursive: true, force: true });
  }
}
