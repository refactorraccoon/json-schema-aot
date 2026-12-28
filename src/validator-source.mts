/**
 * Render the runtime adapter around AJV's standalone validator.
 * Keep source templates separate from artifact staging and publication.
 */
export function validatorModuleSource(standalone: string, fields: readonly string[]): string {
  return `${standalone}
export const fields = ${JSON.stringify(fields)};
export function validate(value) {
  const valid = isValid(value);
  return { valid, errors: valid ? [] : isValid.errors };
}
export const validator = {
  '~standard': {
    version: 1,
    vendor: 'json-schema-aot',
    validate(value) {
      if (isValid(value)) return { value };
      return {
        issues: isValid.errors.map((error) => {
          let pointer = error.instancePath;
          if (error.keyword === 'required')
            pointer += '/' + error.params.missingProperty.replaceAll('~', '~0').replaceAll('/', '~1');
          return {
            message: error.message ?? 'Invalid value',
            path: pointer === '' ? [] : pointer.slice(1).split('/').map((part) => part.replaceAll('~1', '/').replaceAll('~0', '~')),
          };
        }),
      };
    },
  },
};
`;
}

/**
 * Render the validator declarations alongside the independently generated data types.
 */
export function validatorDeclarationSource(declarations: string, name: string): string {
  return `${declarations}
export declare const fields: readonly string[];
export declare const validator: {
  readonly '~standard': {
    readonly version: 1;
    readonly vendor: string;
    readonly validate: (value: unknown) =>
      { readonly value: ${name}; readonly issues?: undefined } |
      { readonly issues: readonly { readonly message: string; readonly path: readonly string[] }[] };
    readonly types?: { readonly input: ${name}; readonly output: ${name} };
  };
};
export declare function isValid(value: unknown): value is ${name};
export declare function validate(value: unknown): {
  valid: boolean;
  errors: readonly {
    instancePath: string;
    message?: string;
    keyword: string;
    params: Record<string, unknown>;
  }[];
};
`;
}
