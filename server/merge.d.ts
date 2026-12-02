export function canonical(rec: unknown): string
export function sameRecord(a: unknown, b: unknown): boolean
export function mergeBook<T extends object>(a: T | undefined, b: T | undefined): T
export function mergeAnnotation<T extends object>(a: T | undefined, b: T | undefined): T
