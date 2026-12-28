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

// 同岗重名时，按整份在册名单区分人员。进入或离开语音频道不会改变标识。
export function displayRoster(staff: StaffMember[]) {
  const used = new Set<string>();
  const duplicates = new Set<string>();
  for (const member of staff) {
    if (!member.hasJoined) continue;
    const key = member.stationId + '/' + member.name;
    if (used.has(key)) duplicates.add(key);
    used.add(key);
  }
  function availableLabel(stationId: string, base: string) {
    let label = base;
    for (let n = 2; used.has(stationId + '/' + label); n++) label = base + '-' + n;
    return label;
  }

  const contactNames = new Map<string, string>();
  const members = staff.map((member) => {
    const { stationId, name, id } = member;
    if (!member.hasJoined || !duplicates.has(stationId + '/' + name)) return member;
    const compact = id.replaceAll('-', '');
    const prefix = compact.length > 6 ? compact.slice(0, 6) : member.invitedAt.toString(36).slice(-6);
    const label = availableLabel(stationId, name + ' #' + prefix);
    used.add(stationId + '/' + label);
    contactNames.set('station:' + id, label);
    return { ...member, name: label };
  });

  function contactName(stationId: string, participant: string | undefined, name: string) {
    if (!participant) return name;
    if (participant.startsWith('manager:') && used.has(stationId + '/' + name))
      return availableLabel(stationId, name + '（负责人）');
    return contactNames.get(participant) ?? name;
  }
  return { members, contactName };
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
