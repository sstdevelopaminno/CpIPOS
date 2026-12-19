// SQL LIKE metacharacters must be treated as literal characters in product names.
export function rwProductNamePattern(value: string): string | null {
  const query = value.trim();
  if (query.length < 2 || query.length > 80 || /[\u0000-\u001f\u007f]/.test(query)) return null;
  return "%" + query.replace(/[\\%_]/g, "\\$&") + "%";
}
