import { useState } from 'react';
import type { StaffMember, Task } from '@stagelink/contracts';
import { dateTime, issueReporterLabel, taskLabel } from '../components/format';
import type { RoomConnection } from '../realtime/connection';

type Operator = { id: string; blocked: boolean; send: RoomConnection['send'] };

function ReceiptActions({ task, operator }: { task: Task; operator: Operator }) {
  const [reporting, setReporting] = useState(false);
  const [note, setNote] = useState('');
  const { blocked, send } = operator;
  const payload = { commandId: task.id };
  const mine = task.memberReceipts?.find((receipt) => receipt.memberId === operator.id);
  if (task.state === 'EXPIRED' || task.state === 'CANCELLED') return null;
  if (mine?.acknowledgedAt === null || task.state === 'PENDING') {
    return (
      <button className="primary" disabled={blocked} onClick={() => send({ type: 'ack', payload })}>
        {task.memberReceipts && !mine ? '代表岗位接单' : '确认收到'}
      </button>
    );
  }
  if (task.state === 'BLOCKED') {
    return (
      <button className="primary" disabled={blocked} onClick={() => send({ type: 'resume', payload })}>
        恢复执行
      </button>
    );
  }
  if (task.state !== 'ACKNOWLEDGED') return null;
  if (reporting) {
    return (
      <form
        className="issue-form"
        onSubmit={(event) => {
          event.preventDefault();
          send({ type: 'reportIssue', payload: { ...payload, note: note.trim() } });
        }}
      >
        <label>
          困难说明
          <textarea
            rows={2}
            maxLength={300}
            required
            autoFocus
            disabled={blocked}
            value={note}
            onChange={(event) => setNote(event.currentTarget.value)}
          />
        </label>
        <div className="button-row">
          <button className="primary" disabled={blocked || !note.trim()}>
            提交困难
          </button>
          <button
            type="button"
            className="text-button"
            disabled={blocked}
            onClick={() => setReporting(false)}
          >
            取消
          </button>
        </div>
      </form>
    );
  }
  return (
    <div className="button-row">
      <button className="primary" disabled={blocked} onClick={() => send({ type: 'complete', payload })}>
        报告完成
      </button>
      <button className="secondary" disabled={blocked} onClick={() => setReporting(true)}>
        报告困难
      </button>
    </div>
  );
}

function MemberReceipts({ task, members }: { task: Task; members: Map<string, StaffMember> }) {
  if (!task.memberReceipts) return <p className="muted">此历史指令未记录个人回执。</p>;
  if (!task.memberReceipts.length) return <p className="muted">这条指令没有应回执成员。</p>;
  const pending = task.memberReceipts.filter(
    (receipt) => receipt.acknowledgedAt === null && !receipt.replaced && !receipt.retired,
  );
  const confirmed = task.memberReceipts.filter((receipt) => receipt.acknowledgedAt !== null);
  const formerGroups = [
    { label: '换下前未回执', receipts: task.memberReceipts.filter((r) => r.acknowledgedAt === null && r.replaced) },
    { label: '移出前未回执', receipts: task.memberReceipts.filter((r) => r.acknowledgedAt === null && r.retired) },
  ];
  return (
    <div className="member-receipts">
      <div>
        <strong>未回执 {pending.length} 人</strong>
        {pending.length > 0 && (
          <ul aria-label="未回执人员">
            {pending.map(({ memberId, memberName }) => {
              const member = members.get(memberId);
              return (
                <li key={memberId} data-member-id={memberId}>
                  {memberName || member?.name || '待加入人员'}
                  {member?.hasJoined === false && <span className="receipt-note"> · 待加入</span>}
                </li>
              );
            })}
          </ul>
        )}
      </div>
      <div>
        <strong>已回执 {confirmed.length} 人</strong>
        {confirmed.length > 0 && (
          <ul aria-label="已回执人员">
            {confirmed.map(({ memberId, memberName, replaced, retired, acknowledgedAt }) => (
              <li key={memberId} data-member-id={memberId}>
                {memberName || members.get(memberId)?.name || '岗位成员'}
                {replaced && <span className="receipt-note"> · 已换下</span>}
                {retired && <span className="receipt-note"> · 已移出</span>}
                <span className="receipt-note"> · {dateTime(acknowledgedAt)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
      {formerGroups.filter((group) => group.receipts.length).map(({ label, receipts }) => (
        <div key={label}>
          <strong>{label} {receipts.length} 人</strong>
          <ul aria-label={label + '人员'}>
            {receipts.map(({ memberId, memberName }) => (
              <li key={memberId} data-member-id={memberId}>
                {memberName || '原岗位成员'}
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

export function TaskList({
  tasks,
  members,
  operator,
  embedded = false,
}: {
  tasks: Task[];
  members: StaffMember[];
  operator?: Operator;
  embedded?: boolean;
}) {
  const [filter, setFilter] = useState('all');
  const visible = tasks.filter((task) => filter === 'all' || task.state === filter);
  const roster = new Map(members.map((member) => [member.id, member]));
  return (
    <section className={operator ? 'panel' : 'station-tasks'}>
      <div className="panel-heading">
        {operator ? <h2>我的指令</h2> : !embedded && <h3>指令与回执</h3>}
        {tasks.length > 0 && (
          <select
            className="compact"
            aria-label="指令状态筛选"
            value={filter}
            onChange={(event) => setFilter(event.currentTarget.value)}
          >
            <option value="all">全部状态</option>
            {Object.entries(taskLabel).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        )}
      </div>
      {visible.length === 0 ? (
        <p className="empty">暂无{filter === 'all' ? '' : taskLabel[filter as Task['state']]}指令</p>
      ) : (
        <div className="task-list">
          {visible.map((task) => {
            const mine =
              operator && task.memberReceipts?.find((receipt) => receipt.memberId === operator.id);
            return (
              <article
                key={task.id}
                className="task"
                data-command-id={task.id}
                data-station-id={task.stationId}
              >
                <div className="task-meta">
                  <time>发布于 {dateTime(task.createdAt)}</time>
                  <span>
                    岗位进度 <span className={'pill ' + task.state}>{taskLabel[task.state]}</span>
                  </span>
                </div>
                <h3>{task.text}</h3>
                {task.audience === 'members' && <small>指定人员指令 · 同岗收件人共享执行进度</small>}
                {task.state === 'CANCELLED' && (
                  <p>
                    取消原因：{task.cancelReason}
                    {task.replacementText && ' · 当时的替代指令：' + task.replacementText}
                  </p>
                )}
                {task.originalText && <p>替代原指令：{task.originalText}</p>}
                {task.ackDeadline !== null && <small>接单截止 {dateTime(task.ackDeadline)}</small>}
                {task.acknowledgedAt !== null && <small>岗位接单 {dateTime(task.acknowledgedAt)}</small>}
                {task.completedAt !== null && <small>报告完成 {dateTime(task.completedAt)}</small>}
                {task.state === 'BLOCKED' && (
                  <p className="task-issue">
                    <span>{task.issueNote}</span>
                    <small>{issueReporterLabel(task)}</small>
                  </p>
                )}
                {operator ? (
                  <>
                    {mine && (
                      <p className="personal-receipt">
                        {mine.acknowledgedAt === null
                          ? '本人未回执'
                          : '本人已回执 · ' + dateTime(mine.acknowledgedAt)}
                      </p>
                    )}
                    {task.memberReceipts && !mine && (
                      <p className="muted">你未列入这条指令的个人回执名单。</p>
                    )}
                    <ReceiptActions key={task.state} task={task} operator={operator} />
                  </>
                ) : (
                  <MemberReceipts task={task} members={roster} />
                )}
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
