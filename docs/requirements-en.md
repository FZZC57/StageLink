# StageLink requirements and acceptance checks

An event manager assigns work to stations, such as the hosts or the sound crew. A station is a team with a shared duty. Each crew member has a separate identity. Audience registration and ticketing are outside the project.

The checks use two fictional hosts, A and B. Give each a separate browser profile. Two tabs in the same profile share a staff session.

## Access and staffing

### R1. Roles and access

Managers register and sign in to manage their own events. A site can require a registration code. Staff enter through an invitation.

**Check.** Sign out and request an activity snapshot. The server returns HTTP 401. Sign in as another manager and check that the first manager’s activity is inaccessible. [Account and activity tests](../tests/integration/workflow.test.ts)

### R2. Activities and stations

An activity needs a name. The manager can add a type, location, start time and description. Each new station starts with an empty roster.

**Check.** Create a Hosts station in two events. Both succeed. A second active Hosts station in the same event is rejected. [Setup](../tests/browser/field-workflow.spec.ts) and [station names](../tests/domain/transactions.test.ts)

### R3. Invitations and handover

Issue 1–100 expiring, single-use invitations per batch. Each link reserves one place. A shareable link also has a QR code. Withdrawing an unused place or removing a member reduces the roster.

**Check.** Request two invitations, lose the reply and retry with the same ID. The roster still has two places. Opening B’s invitation in A’s browser leaves A signed in until B confirms. Reissuing A’s link preserves A’s records. A replacement gets a fresh identity and the original receipts stay with A. [Batch retries](../tests/integration/invitation-batches.test.ts), [handover](../tests/browser/station-reentry.spec.ts) and [reissue](../tests/domain/staff.test.ts)

### R4. Arrival and readiness

Each worker checks in once. Marking a station ready also records the reporting worker’s first arrival if needed. An unclaimed or expired invitation still counts as a place until withdrawn.

**Check.** A checks in and B marks the station ready. B then reports a faulty microphone. The manager sees two arrivals out of two and a station issue, even after a refresh. [Attendance tests](../tests/domain/staff.test.ts)

## Instructions and records

### R5. Dispatch and personal receipts

If two active members at one station use the same name, each can read a short identifier in the attendance view. The manager can match it to the recipient list, receipts and voice contacts. [Same-name workflow](../tests/browser/duplicate-names.spec.ts)

A manager can send an instruction of up to 1,000 characters to 1–50 stations or to 1–50 named staff members who have joined and remain on the roster. The server records the recipients at dispatch. Each station tracks one task status, while each recipient confirms receipt separately.

**Check.** Have A accept before the deadline and finish afterwards. B can still acknowledge the task. On a fresh task, a station that first tries to accept at the deadline is too late. Send the next task to B alone and verify that A cannot see or act on it. [Deadlines](../tests/domain/multi-station.test.ts) and [individual receipts](../tests/integration/staff.test.ts)

### R6. Uncertain results

If the connection stays open but the result is missing after eight seconds, the browser looks up the original request without sending the task again. [Result lookup](../tests/browser/result-lookup.spec.ts)

After a lost reply, the sender can look up the result or retry with the original request ID. An invalid target prevents the whole dispatch.

**Check.** Restart the service and repeat the same request as the same user in the same event. Expect the original instruction ID. Changing the text under that request ID produces a conflict. [Retry tests](../tests/integration/multi-station.test.ts)

### R7. Execution history

Managers can review events in server order, load older records and filter the displayed page by station or keyword.

**Check.** Have A accept and complete a new task. Search for the task text and find the three entries for dispatch, acceptance and completion, newest first. [Keyword search](../tests/browser/field-workflow.spec.ts) and [station filter](../tests/browser/station-removal.spec.ts)

### R8. Reconnection

The browser waits for a fresh, authorised snapshot before enabling actions. It does not queue offline clicks.

**Check.** Disconnect B and publish a task. When B reconnects, the task appears and B’s receipt remains pending until B responds. [Offline workflow](../tests/browser/mobile-reconnect.spec.ts)

### R9. Earlier databases

Upgrades preserve existing instructions, receipts, saved results, valid sessions and unused invitations.

**Check.** Reopen an older database and use the original session. A previous readiness report alone leaves the member’s arrival time unknown. [Session migration](../tests/domain/staff.test.ts) and [saved records](../tests/domain/transactions.test.ts)

### R10. Reporting a problem

A blocked task requires a reason of 1–300 characters. A general station issue allows an optional note of up to 300 characters.

**Check.** A reports a problem after accepting work. The manager sees A’s name, the reason and the time. The station must resume work before anyone can mark the task complete. The earlier report remains in the history. [Issue reporting](../tests/browser/field-workflow.spec.ts) and [state changes](../tests/integration/workflow.test.ts)

### R11. Station voice and private calls

Staff join their own station channel. A manager can select a station. Only one person speaks at a time in each conversation. A turn ends on release, disconnection, three seconds without audio frames or 30 seconds of speaking. Unanswered calls expire after 30 seconds.

**Check.** The manager listens while A and B request the microphone together. Only one voice reaches the manager. End that turn. Once B accepts A’s private call, the manager receives none of their audio. StageLink relays audio without storing it. A spoken reply leaves the task receipt pending. [Voice routing](../tests/integration/voice.test.ts)

### R12. Revisions, closure and export

A manager gives a reason to cancel or replace open assignments. Completed and expired targets retain their outcomes. A replacement for a named task reaches only eligible original recipients at affected stations.

**Check.** Replace an unfinished task, then close its station. Its invitations and sessions stop working. The UTF-8 CSV still shows the original receipts, revision reason and replacement ID. Times are in UTC. [Revision and export](../tests/browser/recap.spec.ts) and [station closure](../tests/integration/station-removal.test.ts)

## Quality requirements

| Requirement | Acceptance check |
| --- | --- |
| Q1. Access control | Try a write or WebSocket upgrade from a disallowed origin. Both fail. A valid staff session cannot access another station’s tasks. [HTTP and WebSocket tests](../tests/integration/lan.test.ts) and [task visibility](../tests/integration/multi-station.test.ts) |
| Q2. Durability | Force an event write to fail. The instruction, targets, activity sequence and saved results remain unchanged. The server sends updates only after the transaction commits. [Rollback tests](../tests/domain/transactions.test.ts) |
| Q3. Mobile use | In portrait view, check in, acknowledge, report a problem, resume and finish. Verify that connection status is visible. [Browser workflow](../tests/browser/field-workflow.spec.ts) and [audio tests](../tests/browser/voice.spec.ts) |

Browser tests use a simulated phone viewport and a test tone. Check microphone permission, audibility and lock-screen recovery on real phones over trusted HTTPS. Capacity and delay on venue Wi-Fi require separate measurements.
