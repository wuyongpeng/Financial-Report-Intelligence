import { formatCredit } from '@/lib/credit';
import { matchesQuickSearch } from '@/lib/admin-table-search';

export type AdminUserFilter = 'all' | 'credit_empty' | 'disabled';

export type AdminUserUnlimitedSource = 'env' | 'db' | 'both' | null;

export type AdminUserRecord = {
  id: string;
  username: string;
  createdAt: string;
  /** Credits used today (Asia/Shanghai day). */
  creditSpent: number;
  /** Model calls today and since the account was created. */
  callsToday: number;
  callsTotal: number;
  /** Credits granted per day. */
  dailyCredit: number;
  unlimited: boolean;
  unlimitedSource: AdminUserUnlimitedSource;
  disabledAt: string | null;
  lastAskAt: string | null;
};

export type AdminUserCounts = {
  all: number;
  creditEmpty: number;
  disabled: number;
};

export function unlimitedSource(envUnlimited: boolean, dbUnlimited: boolean): AdminUserUnlimitedSource {
  if (envUnlimited && dbUnlimited) return 'both';
  if (envUnlimited) return 'env';
  if (dbUnlimited) return 'db';
  return null;
}

export function accountIsUnlimited(envUnlimited: boolean, dbUnlimited: boolean) {
  return Boolean(envUnlimited || dbUnlimited);
}

export type CreditFields = Pick<AdminUserRecord, 'creditSpent' | 'dailyCredit' | 'unlimited'>;

export function creditRemaining(user: CreditFields) {
  return Math.max(0, Math.round((user.dailyCredit - user.creditSpent) * 10) / 10);
}

/** "remaining / granted" for today, or a note that the account has no limit. */
export function creditLabel(user: CreditFields) {
  if (user.unlimited) return '积分不限';
  return `${formatCredit(creditRemaining(user))} / ${formatCredit(user.dailyCredit)}`;
}

export function isCreditEmpty(user: CreditFields) {
  return !user.unlimited && user.dailyCredit - user.creditSpent <= 0;
}

export function statusLabel(disabledAt: string | null) {
  return disabledAt ? '已停用' : '正常';
}

export function countAdminUsers(users: AdminUserRecord[]): AdminUserCounts {
  return {
    all: users.length,
    creditEmpty: users.filter(isCreditEmpty).length,
    disabled: users.filter((user) => Boolean(user.disabledAt)).length,
  };
}

export function filterAdminUsers(users: AdminUserRecord[], filter: AdminUserFilter, query: string) {
  return users.filter((user) => {
    if (filter === 'credit_empty' && !isCreditEmpty(user)) return false;
    if (filter === 'disabled' && !user.disabledAt) return false;
    return matchesQuickSearch(query, [
      user.username,
      creditLabel(user),
      statusLabel(user.disabledAt),
    ]);
  });
}

export function canClearDbUnlimited(source: AdminUserUnlimitedSource) {
  return source === 'db' || source === 'both';
}

/** Daily credits an admin grants. 0 means the account cannot use the system model. */
export function parseDailyCredit(value: unknown) {
  const raw = typeof value === 'number' ? value : typeof value === 'string' ? Number(value.trim()) : NaN;
  if (!Number.isInteger(raw) || raw < 0) throw new Error('每日积分须为不小于 0 的整数');
  if (raw > 1_000_000) throw new Error('每日积分不能超过 1000000');
  return raw;
}

export function parseAdminUserFilter(value: unknown): AdminUserFilter {
  if (value === 'credit_empty' || value === 'disabled' || value === 'all') return value;
  return 'all';
}
