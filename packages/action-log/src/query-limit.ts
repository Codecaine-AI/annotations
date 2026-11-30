export function isValidQueryLimit(limit: number): boolean {
  return Number.isInteger(limit) && limit >= 1;
}
