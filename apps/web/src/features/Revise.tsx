import { useEffect, useRef, useState } from 'react';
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
  const [commandId, setCommandId] = useState('');
  const submittedId = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (successfulRequestId && successfulRequestId === submittedId.current) {
      setCommandId('');
      submittedId.current = undefined;
    }
  }, [successfulRequestId]);
  const stationNames = new Map(snapshot.stations.map((station) => [station.id, station.name]));
  const choices = new Map<string, { text: string; stations: string[]; directed: boolean }>();
  for (const task of snapshot.tasks) {
    const name = stationNames.get(task.stationId);
    if (!name || !['PENDING', 'ACKNOWLEDGED', 'BLOCKED'].includes(task.state)) continue;
    const choice = choices.get(task.id);
    if (choice) choice.stations.push(name);
    else choices.set(task.id, { text: task.text, stations: [name], directed: task.audience === 'members' });
  }
  if (!choices.size) return null;
  const selected = choices.get(commandId);
  return (
    <details className="panel revision-panel">
      <summary>取消或替代指令</summary>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (blocked || !selected) return;
          const data = new FormData(event.currentTarget);
          const replacement = String(data.get('replacement')).trim();
          submittedId.current = send({
            type: 'revise',
            payload: {
              commandId,
              reason: String(data.get('reason')).trim(),
              ...(replacement && { replacement }),
            },
          });
        }}
      >
        <label>
          原指令
          <select
            name="command"
            required
            disabled={blocked}
            value={selected ? commandId : ''}
            onChange={(event) => setCommandId(event.currentTarget.value)}
          >
            <option value="">选择原指令</option>
            {[...choices].map(([id, choice]) => (
              <option key={id} value={id}>
                {choice.text} · {choice.directed && '指定人员 · '}{choice.stations[0]}
                {choice.stations.length > 1 && '等 ' + choice.stations.length + ' 个岗位'} ·{' '}
                {id.slice(0, 8)}
              </option>
            ))}
          </select>
        </label>
        <fieldset key={selected ? commandId : ''} disabled={blocked || !selected}>
          {selected && <small>本次影响岗位：{selected.stations.join('、')}</small>}
          {selected?.directed && <small>替代指令仍发给原收件人中在册的工作人员。</small>}
          <label>
            取消原因
            <input name="reason" required maxLength={300} />
          </label>
          <label>
            替代指令（留空仅取消）
            <textarea name="replacement" maxLength={1000} />
          </label>
          <button className="primary wide">确认更改</button>
        </fieldset>
      </form>
    </details>
  );
}
