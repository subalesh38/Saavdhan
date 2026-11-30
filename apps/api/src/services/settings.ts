import type { BankSettings } from "@prisma/client";
import type { BankSettingsValues, Language } from "@saavdhan/core";
import type { SettingsDto } from "@saavdhan/shared";
import type { Deps } from "../deps.js";
import { notFound } from "../errors.js";
import { runInTx, type Tx } from "../uow.js";

export function toSettingsValues(s: BankSettings): BankSettingsValues {
  return {
    tpThresholdPaise: Number(s.tpThresholdPaise),
    newPayeeWindowDays: s.newPayeeWindowDays,
    warnNewPayeeCount: s.warnNewPayeeCount,
    cumulativeWindowDays: s.cumulativeWindowDays,
    cumulativeLimitPaise: Number(s.cumulativeLimitPaise),
    newPayeeDefinitionDays: s.newPayeeDefinitionDays,
    tpResponseSeconds: s.tpResponseSeconds,
    eligibleMinAge: s.eligibleMinAge,
    tpChangeCoolingHours: s.tpChangeCoolingHours,
    approvalValidityMinutes: s.approvalValidityMinutes,
    enabledLanguages: s.enabledLanguages as Language[],
  };
}

export async function loadSettings(tx: Tx, bankId: string): Promise<BankSettingsValues> {
  const s = await tx.bankSettings.findUnique({ where: { bankId } });
  if (!s) throw notFound("Bank settings");
  return toSettingsValues(s);
}

export async function getSettings(deps: Deps, bankId: string): Promise<SettingsDto> {
  return loadSettings(deps.prisma, bankId);
}

export async function updateSettings(deps: Deps, bankId: string, patch: Partial<SettingsDto>): Promise<SettingsDto> {
  return runInTx(deps, { bankId, actor: `bank:${bankId}` }, async (uow) => {
    const before = await loadSettings(uow.tx, bankId);
    const { tpThresholdPaise, cumulativeLimitPaise, ...rest } = patch;
    const updated = await uow.tx.bankSettings.update({
      where: { bankId },
      data: {
        ...rest,
        ...(tpThresholdPaise !== undefined ? { tpThresholdPaise: BigInt(tpThresholdPaise) } : {}),
        ...(cumulativeLimitPaise !== undefined ? { cumulativeLimitPaise: BigInt(cumulativeLimitPaise) } : {}),
      },
    });
    const after = toSettingsValues(updated);
    await uow.audit("SETTINGS_UPDATED", "BankSettings", updated.id, before, after);
    return after;
  });
}
