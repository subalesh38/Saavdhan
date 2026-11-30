import type { Deps } from "../deps.js";

/** Read-only view of the append-only audit log, scoped to the calling bank. */
export async function listAudit(deps: Deps, bankId: string, entityId: string | undefined, limit: number) {
  // One entity: its full history, oldest first. No filter: the most recent entries (still shown oldest first).
  const rows = entityId
    ? await deps.prisma.auditLog.findMany({ where: { bankId, entityId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: limit })
    : (await deps.prisma.auditLog.findMany({ where: { bankId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: limit })).reverse();
  return {
    entries: rows.map((r) => ({
      id: r.id,
      actor: r.actor,
      action: r.action,
      entityType: r.entityType,
      entityId: r.entityId,
      before: r.before,
      after: r.after,
      createdAt: r.createdAt.toISOString(),
    })),
  };
}
