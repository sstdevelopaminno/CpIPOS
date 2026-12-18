type FloorGeometry = { position_x: number; position_y: number; width: number; height: number; rotation: number };
export type FloorBounds = { minX: number; minY: number; maxX: number; maxY: number };
export type FloorViewport = { zoom: number; pan: { x: number; y: number } };

export function getFloorBounds(items: readonly FloorGeometry[]): FloorBounds | null {
  let bounds: FloorBounds | null = null;
  for (const item of items) {
    const [x, y, width, height, rotation] = [item.position_x, item.position_y, item.width, item.height, item.rotation].map(Number);
    if (![x, y, width, height, rotation].every(Number.isFinite) || width <= 0 || height <= 0) continue;
    const r = rotation * Math.PI / 180;
    const halfW = (Math.abs(Math.cos(r)) * width + Math.abs(Math.sin(r)) * height) / 2;
    const halfH = (Math.abs(Math.sin(r)) * width + Math.abs(Math.cos(r)) * height) / 2;
    const cx = x + width / 2;
    const cy = y + height / 2;
    const next = { minX: cx - halfW, minY: cy - halfH, maxX: cx + halfW, maxY: cy + halfH };
    bounds = bounds ? { minX: Math.min(bounds.minX, next.minX), minY: Math.min(bounds.minY, next.minY), maxX: Math.max(bounds.maxX, next.maxX), maxY: Math.max(bounds.maxY, next.maxY) } : next;
  }
  return bounds;
}

export function fitFloorViewport(bounds: FloorBounds, width: number, height: number): FloorViewport | null {
  const contentW = bounds.maxX - bounds.minX;
  const contentH = bounds.maxY - bounds.minY;
  const gutter = 12;
  if (width <= gutter * 2 || height <= gutter * 2 || contentW <= 0 || contentH <= 0) return null;
  const zoom = Math.max(0.4, Math.min(2.4, (width - gutter * 2) / contentW, (height - gutter * 2) / contentH));
  return { zoom, pan: { x: (width - contentW * zoom) / 2 - bounds.minX * zoom, y: (height - contentH * zoom) / 2 - bounds.minY * zoom } };
}
