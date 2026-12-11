/**
 * Commit run-history deletions only after the candidate history is durable.
 * The in-memory map is deliberately untouched when persistence rejects.
 */
export async function deleteRunsTransactionally({ runs, ids, persist }) {
  if (!(runs instanceof Map)) throw new TypeError("runs must be a Map.");
  if (!Array.isArray(ids) || typeof persist !== "function") throw new TypeError("ids and persist are required.");
  const requested = ids.map(id => runs.get(id));
  const deleted = requested.filter(Boolean);
  const deletedIds = new Set(deleted.map(run => run.id));
  const remaining = [...runs.values()].filter(run => !deletedIds.has(run.id));

  await persist(remaining);

  for (const id of deletedIds) runs.delete(id);
  return {
    deleted: [...deletedIds],
    notFound: ids.filter(id => !deletedIds.has(id)),
    remaining,
  };
}
