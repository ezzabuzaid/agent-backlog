export function publishCommand({
  kind,
  folder,
  message,
}: {
  readonly kind: 'snapshot' | 'update';
  readonly folder: string;
  readonly message: string;
}): string {
  return `npx nx run eval-dataset:publish-${kind} --folder=${folder} --message="${message}"`;
}
