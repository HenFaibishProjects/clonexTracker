export function compareStableVersions(first: string, second: string): number {
  const firstParts = first.split('.').map(Number);
  const secondParts = second.split('.').map(Number);
  const differingIndex = firstParts.findIndex((part, index) => part !== secondParts[index]);
  return differingIndex === -1 ? 0 : firstParts[differingIndex] - secondParts[differingIndex];
}
