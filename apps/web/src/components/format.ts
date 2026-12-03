import type { StaffMember, Station, Task } from '@stagelink/contracts';

export function attendanceLabel(member: StaffMember) {
  if (member.arrivedAt !== null) return '已到岗';
  return member.hasJoined === false ? '待加入' : '待到岗';
}

export const readinessLabel: Record<Station['readiness'], string> = {
  NOT_READY: '未准备',
  READY: '已准备',
  ISSUE: '有问题',
};
export const taskLabel: Record<Task['state'], string> = {
  PENDING: '待确认',
  ACKNOWLEDGED: '已确认',
  BLOCKED: '执行受阻',
  COMPLETED: '已完成',
  EXPIRED: '已过期',
};

const activityDateFormat = new Intl.DateTimeFormat('zh-CN', {
  dateStyle: 'long',
  timeStyle: 'short',
  hourCycle: 'h23',
});

export function activityStartTime(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? '时间待定' : activityDateFormat.format(date);
}

export function dateTime(value: number | string | null) {
  if (value === null || value === '') return '未设置';
  const date = new Date(value);
  return Number.isNaN(date.valueOf())
    ? '未设置'
    : date.toLocaleString('zh-CN', {
        month: 'numeric',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      });
}
