import { z } from 'zod';

const id = z.string().min(1).max(128);
const timestamp = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const name = z.string().trim().min(1).max(80);
const description = z.string().trim().max(400);
export const readinessSchema = z.enum(['NOT_READY', 'READY', 'ISSUE']);
export const taskStateSchema = z.enum([
  'PENDING',
  'ACKNOWLEDGED',
  'BLOCKED',
  'COMPLETED',
  'EXPIRED',
  'CANCELLED',
]);

export const activityInputSchema = z
  .object({
    name,
    kind: z.string().trim().max(80).default(''),
    location: z.string().trim().max(160).default(''),
    startsAt: z.string().datetime({ offset: true }).nullable().default(null),
    description: description.default(''),
  })
  .strict();
export const stationInputSchema = z.object({ name, description: description.default('') }).strict();
export const REGISTRATION_CODE_REQUIRED = 'REGISTRATION_CODE_REQUIRED';
export const MAX_REGISTRATION_CODE_LENGTH = 256;
export const registerSchema = z
  .object({
    username: name,
    password: z.string().min(10).max(200),
    registrationCode: z.string().max(MAX_REGISTRATION_CODE_LENGTH).optional(),
  })
  .strict();
export const loginSchema = z
  .object({ username: z.string().trim().min(1).max(100), password: z.string().min(1).max(256) })
  .strict();
export const invitationTokenSchema = z.object({ token: z.string().min(1).max(256) }).strict();
export const joinSchema = invitationTokenSchema.extend({
  name: name.optional(),
  expectedActorId: id.nullable().optional(),
});
export type InvitationPreview = {
  current: { actorId: string; memberName: string; stationName: string } | null;
  invitation:
    | { state: 'available'; activityName: string; stationName: string; purpose?: 'join' | 'recover' }
    | { state: 'current' | 'unavailable' };
};
export const MAX_STAFF_INVITATIONS = 100;
export const staffInvitationInputSchema = z
  .object({ count: z.number().int().min(1).max(MAX_STAFF_INVITATIONS), requestId: z.string().uuid().optional() })
  .strict();

export const activitySchema = activityInputSchema.extend({ id });
export const stationSchema = stationInputSchema.extend({
  id,
  activityId: id,
  readiness: readinessSchema,
  note: z.string(),
  issueReportedBy: z.string().nullable().optional(),
  issueReportedAt: timestamp.nullable().optional(),
});
export const taskSchema = z.object({
  id,
  stationId: id,
  audience: z.literal('members').optional(),
  text: z.string(),
  ackDeadline: timestamp.nullable(),
  state: taskStateSchema,
  issueNote: z.string().default(''),
  issueReportedBy: z.string().nullable().optional(),
  issueReportedAt: timestamp.nullable().optional(),
  cancelReason: z.string().nullable().optional(),
  replacementText: z.string().nullable().optional(),
  originalText: z.string().nullable().optional(),
  createdAt: timestamp,
  acknowledgedAt: timestamp.nullable(),
  completedAt: timestamp.nullable(),
  memberReceipts: z
    .array(
      z.object({
        memberId: id,
        acknowledgedAt: timestamp.nullable(),
        memberName: z.string().optional(),
        replaced: z.literal(true).optional(),
        retired: z.literal(true).optional(),
      }),
    )
    .nullable()
    .optional(),
});
export const sessionSchema = z.object({
  actorId: id,
  role: z.enum(['manager', 'station']),
  username: z.string().optional(),
  activityId: id.nullable(),
  stationId: id.nullable(),
});
export const staffMemberSchema = z.object({
  id,
  stationId: id,
  name: z.string(),
  invitedAt: timestamp,
  arrivedAt: timestamp.nullable(),
  hasJoined: z.boolean().optional(),
  inviteExpiresAt: timestamp.nullable(),
  inviteVersion: id.nullable().optional(),
});
export const stationAttendanceSchema = z.object({
  stationId: id,
  invitedCount: timestamp,
  arrivedCount: timestamp,
});

const envelope = z.object({ protocolVersion: z.literal(1), requestId: id, activityId: id });
const commandTarget = z.object({ commandId: id }).strict();
export const MAX_COMMAND_TARGETS = 50;
const publishFields = {
  text: z.string().trim().min(1).max(1000),
  ackDeadline: timestamp.nullable().optional(),
};
const publish = envelope
  .extend({
    type: z.literal('publish'),
    payload: z.union([
      z.object({ ...publishFields, stationId: id }).strict(),
      z.object({
        ...publishFields,
        memberIds: z.array(id).min(1).max(MAX_COMMAND_TARGETS)
          .refine((ids) => new Set(ids).size === ids.length, '目标人员不能重复'),
      }).strict(),
      z
        .object({
          ...publishFields,
          stationIds: z
            .array(id)
            .min(1)
            .max(MAX_COMMAND_TARGETS)
            .refine((ids) => new Set(ids).size === ids.length, '目标岗位不能重复'),
        })
        .strict(),
    ]),
  })
  .strict();
const ready = envelope
  .extend({
    type: z.literal('ready'),
    payload: z
      .object({
        readiness: readinessSchema,
        note: z.string().trim().max(300).optional(),
      })
      .strict(),
  })
  .strict();
const ack = envelope.extend({ type: z.literal('ack'), payload: commandTarget }).strict();
const complete = envelope.extend({ type: z.literal('complete'), payload: commandTarget }).strict();
const arrive = envelope.extend({ type: z.literal('arrive'), payload: z.object({}).strict() }).strict();
const reportIssue = envelope
  .extend({
    type: z.literal('reportIssue'),
    payload: commandTarget.extend({ note: z.string().trim().min(1).max(300) }),
  })
  .strict();
const resume = envelope.extend({ type: z.literal('resume'), payload: commandTarget }).strict();

export const operationSchema = z.discriminatedUnion('type', [
  publish,
  envelope
    .extend({
      type: z.literal('revise'),
      payload: commandTarget.extend({
        reason: z.string().trim().min(1).max(300),
        replacement: z.string().trim().min(1).max(1000).optional(),
      }),
    })
    .strict(),
  ready,
  ack,
  complete,
  arrive,
  reportIssue,
  resume,
]);
export const clientMessageSchema = z.union([
  operationSchema,
  z.object({ type: z.literal('sync') }).strict(),
]);
export const businessEventSchema = z.object({
  eventId: id,
  type: z.string(),
  activityId: id,
  seq: timestamp,
  serverTime: timestamp,
  payload: z.object({ stationId: id.nullable(), commandId: id.optional(), summary: z.string() }),
});
export const snapshotSchema = z.object({
  activity: activitySchema,
  stations: z.array(stationSchema),
  archivedStations: z.array(stationSchema.pick({ id: true, name: true })).optional(),
  tasks: z.array(taskSchema),
  events: z.array(businessEventSchema),
  throughSeq: timestamp,
  online: z.array(id),
  attendance: z.array(stationAttendanceSchema).default([]),
  staff: z.array(staffMemberSchema).default([]),
});
export const resultSchema = z.object({
  type: z.literal('result'),
  requestId: id,
  ok: z.boolean(),
  code: z.string().optional(),
  message: z.string().optional(),
  commandId: id.optional(),
});
export const serverMessageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('snapshot'), snapshot: snapshotSchema, serverTime: timestamp.optional() }),
  z.object({ type: z.literal('event'), event: businessEventSchema }),
  resultSchema,
]);

export type Activity = z.infer<typeof activitySchema>;
export type Station = z.infer<typeof stationSchema>;
export type Task = z.infer<typeof taskSchema>;
export type Readiness = z.infer<typeof readinessSchema>;
export type TaskState = z.infer<typeof taskStateSchema>;
export type Session = z.infer<typeof sessionSchema>;
export type StaffMember = z.infer<typeof staffMemberSchema>;
export type StationAttendance = z.infer<typeof stationAttendanceSchema>;
export type Operation = z.infer<typeof operationSchema>;
export type ClientMessage = z.infer<typeof clientMessageSchema>;
export type ServerMessage = z.infer<typeof serverMessageSchema>;
export type BusinessEvent = z.infer<typeof businessEventSchema>;
export type Snapshot = z.infer<typeof snapshotSchema>;
export type OperationResult = z.infer<typeof resultSchema>;

export const VOICE_SAMPLE_RATE = 16_000;
export const VOICE_FRAME_SAMPLES = 640;
export const voiceClientMessageSchema = z.union([
  z.object({ type: z.enum(['talk', 'release']), callId: z.string().uuid().optional() }).strict(),
  z.object({ type: z.literal('invite'), participant: z.string().min(1).max(160) }).strict(),
  z.object({ type: z.enum(['accept', 'end']), callId: z.string().uuid() }).strict(),
]);
export const voiceStateSchema = z.object({
  type: z.literal('state'),
  listeners: z.number().int().positive(),
  speaker: z.string().nullable(),
  speakerParticipant: z.string().optional(),
  selfSpeaking: z.boolean(),
  contacts: z.array(z.object({ participant: z.string(), name: z.string() })).optional(),
  call: z.object({
    id: z.string(),
    participant: z.string().optional(),
    name: z.string(),
    phase: z.enum(['outgoing', 'incoming', 'active']),
  }).nullable().optional(),
});
export const voiceServerMessageSchema = z.discriminatedUnion('type', [
  voiceStateSchema,
  z.object({ type: z.literal('error'), message: z.string() }),
]);
export type VoiceState = z.infer<typeof voiceStateSchema>;
export type VoiceServerMessage = z.infer<typeof voiceServerMessageSchema>;
