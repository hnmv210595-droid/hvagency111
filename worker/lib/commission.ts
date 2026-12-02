import { parsePolicy, type CommissionPolicy } from '../../shared/CommissionTierService';
import { setSetting } from './settings';

export const COMMISSION_POLICY_SETTING = 'commission_policy';

export async function loadCommissionPolicy(db: D1Database): Promise<CommissionPolicy> {
  const row = await db
    .prepare('SELECT value FROM system_settings WHERE key = ?')
    .bind(COMMISSION_POLICY_SETTING)
    .first<{ value: string }>();
  if (!row?.value) return parsePolicy(null);
  try {
    return parsePolicy(JSON.parse(row.value));
  } catch {
    return parsePolicy(null);
  }
}

export async function saveCommissionPolicy(db: D1Database, policy: CommissionPolicy, userId: string): Promise<void> {
  await setSetting(db, COMMISSION_POLICY_SETTING, JSON.stringify(policy), userId);
}
