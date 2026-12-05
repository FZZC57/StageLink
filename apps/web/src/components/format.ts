import type { StaffMember, Station, Task } from '@stagelink/contracts';

export function localFields(timestamp: number) {
  const d = new Date(timestamp);
  const pad = (n: number) => String(n).padStart(2, '0');
  return {
    date: `${String(d.getFullYear()).padStart(4, '0')}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
    time: `${pad(d.getHours())}:${pad(d.getMinutes())}`,
  };
}

export function parseLocalTime(date: string, time: string) {
  const value = new Date(date + 'T' + time);
  const local = localFields(value.getTime());
  return local.date === date && local.time === time ? value : null;
}

export function attendanceLabel(member: StaffMember) {
  if (member.arrivedAt !== null) return '已到岗';
  return member.hasJoined === false ? '待加入' : '待到岗';
}

export function issueReporterLabel(report: {
  issueReportedBy?: string | null;
  issueReportedAt?: number | null;
}) {
  const by = report.issueReportedBy ? '上报人：' + report.issueReportedBy : '上报人未记录';
  return report.issueReportedAt == null ? by : by + ' · 上报于 ' + dateTime(report.issueReportedAt);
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
  CANCELLED: '已取消',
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
