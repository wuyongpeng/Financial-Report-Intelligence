'use client';

import { useCallback, useEffect, useState } from 'react';
import { AdminHeader, AdminMain, adminStyles as s } from '../_components/admin-shell';

type ModelRow = {
  model: string;
  inputPrice: number;
  outputPrice: number;
  priced: boolean;
  calls: number;
  credits: number;
};

type ModelList = { reachable: boolean; authorized: boolean; items: ModelRow[] };

function priceText(value: number) {
  return Number.isInteger(value) ? String(value) : String(Number(value.toPrecision(4)));
}

export function ModelsAdminClient() {
  const [list, setList] = useState<ModelList | null>(null);
  const [edits, setEdits] = useState<Record<string, { inputPrice: string; outputPrice: string }>>({});
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const load = useCallback(async () => {
    setError('');
    try {
      const response = await fetch('/api/admin/models', { cache: 'no-store', credentials: 'same-origin' });
      const body = await response.json().catch(() => ({})) as Partial<ModelList> & { error?: string };
      if (!response.ok) throw new Error(body.error || '加载失败');
      setList({ reachable: Boolean(body.reachable), authorized: Boolean(body.authorized), items: body.items ?? [] });
    } catch (e) {
      setError(e instanceof Error ? e.message : '加载失败');
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function save(model: string) {
    const edit = edits[model];
    if (!edit) return;
    setError('');
    setNotice('');
    try {
      const response = await fetch('/api/admin/models', {
        method: 'PUT',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model, inputPrice: edit.inputPrice, outputPrice: edit.outputPrice }),
      });
      const body = await response.json().catch(() => ({})) as { error?: string };
      if (!response.ok) throw new Error(body.error || '保存失败');
      setNotice(`已保存 ${model} 的单价`);
      setEdits((current) => {
        const next = { ...current };
        delete next[model];
        return next;
      });
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : '保存失败');
    }
  }

  function startEdit(row: ModelRow) {
    setEdits((current) => ({
      ...current,
      [row.model]: { inputPrice: priceText(row.inputPrice), outputPrice: priceText(row.outputPrice) },
    }));
  }

  const status = !list
    ? '正在读取模型网关…'
    : !list.reachable
      ? '暂时连不上模型网关。'
      : !list.authorized
        ? '已连上模型网关，但它没有接受 Eva 的内部密钥，请检查 EVA_GATEWAY_KEY。'
        : list.items.length === 0
          ? '模型网关运行中，还没有可用的模型。请检查上游渠道的配置。'
          : '模型网关运行中。单价是每千 token 的元数，1000 积分对应 1 元。';

  return (
    <AdminMain>
      <AdminHeader title="模型管理" activeHref="/admin/models" />
      <p style={{ ...s.muted, margin: '0 0 12px' }}>{status}</p>
      {error ? <p style={s.err}>{error}</p> : null}
      {notice ? <p style={{ ...s.muted, color: '#15803d' }}>{notice}</p> : null}
      <div style={s.tableWrap}>
        <table style={s.table}>
          <thead>
            <tr>
              <th style={s.th}>模型</th>
              <th style={s.th}>输入单价（元 / 千 token）</th>
              <th style={s.th}>输出单价（元 / 千 token）</th>
              <th style={s.th}>今日调用</th>
              <th style={s.th}>今日积分</th>
              <th style={s.th}>操作</th>
            </tr>
          </thead>
          <tbody>
            {(list?.items ?? []).map((row) => {
              const edit = edits[row.model];
              return (
                <tr key={row.model}>
                  <td style={{ ...s.td, whiteSpace: 'nowrap' }}>{row.model}{row.priced ? '' : '（未定价，按默认单价）'}</td>
                  <td style={s.td}>
                    {edit ? (
                      <input style={s.input} type="number" min={0} step="any" value={edit.inputPrice}
                        onChange={(e) => setEdits({ ...edits, [row.model]: { ...edit, inputPrice: e.target.value } })} />
                    ) : priceText(row.inputPrice)}
                  </td>
                  <td style={s.td}>
                    {edit ? (
                      <input style={s.input} type="number" min={0} step="any" value={edit.outputPrice}
                        onChange={(e) => setEdits({ ...edits, [row.model]: { ...edit, outputPrice: e.target.value } })} />
                    ) : priceText(row.outputPrice)}
                  </td>
                  <td style={s.td}>{row.calls}</td>
                  <td style={s.td}>{Math.round(row.credits * 10) / 10}</td>
                  <td style={{ ...s.td, whiteSpace: 'nowrap' }}>
                    {edit ? (
                      <>
                        <button type="button" style={textAct} onClick={() => void save(row.model)}>保存</button>
                        <button type="button" style={textAct} onClick={() => setEdits((current) => {
                          const next = { ...current };
                          delete next[row.model];
                          return next;
                        })}>取消</button>
                      </>
                    ) : (
                      <button type="button" style={textAct} onClick={() => startEdit(row)}>修改单价</button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </AdminMain>
  );
}

const textAct = {
  border: 0, background: 'transparent', padding: '0 6px', fontSize: 12, fontWeight: 600,
  color: '#1f4fad', cursor: 'pointer',
} as const;
