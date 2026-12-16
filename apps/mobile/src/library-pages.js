export const PAGE = 100;
export const OVERLAP = 100;
// Android pages by position: each page reads back over the last one and continues after its final photo, named in the cursor.
export async function offsetPage(query, after, { size = PAGE, overlap = OVERLAP } = {}) {
  const [position, anchor] = String(after || "").split(":");
  const offset = Number(position) || 0;
  const from = anchor ? Math.max(0, offset - overlap) : offset;
  const page = await query(from ? String(from) : null, size + offset - from);
  const at = anchor ? page.assets.findIndex((asset) => asset.id === anchor) : -1;
  const last = page.assets.at(-1);
  return {
    ...page,
    assets: at < 0 ? page.assets : page.assets.slice(at + 1),
    endCursor: last ? `${from + page.assets.length}:${last.id}` : page.endCursor,
  };
}
