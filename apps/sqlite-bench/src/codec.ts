/**
 * The JSON of a workload and its oracle: each BigInt as { $bigint } and each
 * BLOB as { $blob } in base64, so a value SQLite gave keeps its type.
 */
export function encode(value: unknown, indent?: number): string {
  return JSON.stringify(
    value,
    (_key, item: unknown) => {
      if (typeof item === 'bigint') return { $bigint: item.toString() };
      if (item instanceof Uint8Array) {
        return { $blob: Buffer.from(item).toString('base64') };
      }
      return item;
    },
    indent,
  );
}

/** The value that `encode` wrote: { $bigint } and { $blob } back to their types. */
export function decode(text: string): unknown {
  return JSON.parse(text, (_key, item: unknown) => {
    if (typeof item !== 'object' || item === null) return item;
    const keys = Object.keys(item);
    if (keys.length !== 1) return item;
    if ('$bigint' in item && typeof item.$bigint === 'string') {
      return BigInt(item.$bigint);
    }
    if ('$blob' in item && typeof item.$blob === 'string') {
      return new Uint8Array(Buffer.from(item.$blob, 'base64'));
    }
    return item;
  });
}
