import { useEffect, useRef } from 'react';
import type { Snapshot } from '@stagelink/contracts';
import type { RoomConnection } from '../realtime/connection';

export function Revise({
  snapshot,
  blocked,
  send,
  successfulRequestId,
}: {
  snapshot: Snapshot;
  blocked: boolean;
  send: RoomConnection['send'];
  successfulRequestId: string | null;
}) {
  const formRef = useRef<HTMLFormElement>(null);
  const submittedId = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (successfulRequestId && successfulRequestId === submittedId.current) {
      formRef.current?.reset();
      submittedId.current = undefined;
    }
  }, [successfulRequestId]);
  const active = new Set(snapshot.stations.map((s) => s.id));
  const choices = new Map(
    snapshot.tasks
      .filter((t) => active.has(t.stationId) && ['PENDING', 'ACKNOWLEDGED', 'BLOCKED'].includes(t.state))
      .map((t) => [t.id, t]),
  );
  if (!choices.size) return null;
  return (
    <details className="panel">
      <summary>取消或替代指令</summary>
      <form
        ref={formRef}
        onSubmit={(event) => {
          event.preventDefault();
          const form = event.currentTarget;
          const data = new FormData(form);
          const replacement = String(data.get('replacement')).trim();
          submittedId.current = send({
            type: 'revise',
            payload: {
              commandId: String(data.get('command')),
              reason: String(data.get('reason')).trim(),
              ...(replacement && { replacement }),
            },
          });
        }}
      >
        <fieldset disabled={blocked}>
          <label>
            原指令
            <select name="command" required defaultValue="">
              <option value="">选择原指令</option>
              {[...choices.values()].map((t) => (
                <option key={t.id} value={t.id}>
                  {t.text} · {t.id.slice(0, 8)}
                </option>
              ))}
            </select>
          </label>
          <label>
            取消原因
            <input name="reason" required maxLength={300} />
          </label>
          <label>
            替代指令（留空仅取消）
            <textarea name="replacement" maxLength={1000} />
          </label>
          <small>更改适用于原指令仍在执行的岗位，已完成的岗位保留原结果。</small>
          <button>确认更改</button>
        </fieldset>
      </form>
    </details>
  );
}
