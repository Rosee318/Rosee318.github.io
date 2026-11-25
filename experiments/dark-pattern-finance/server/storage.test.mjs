import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, access } from "node:fs/promises";
import { createHash } from "node:crypto";
import { validatePayload } from "./validation.mjs";
import {
  fixture,
  currentFixture,
  event,
  TEST_TOKEN,
  TEST_STUDY,
  CURRENT_TEST_STUDY,
  COMPLETE_CHOICES,
  CURRENT_COMPLETE_CHOICES,
} from "./test-fixtures.mjs";

const dependency = new URL("./.qa/node_modules/@electric-sql/pglite/dist/index.js", import.meta.url);
let available = true;
try {
  await access(dependency);
} catch (_) {
  available = false;
}

test(
  "PostgreSQL migration and ingestion invariants",
  { skip: available ? false : "Install @electric-sql/pglite in server/.qa for PostgreSQL integration tests" },
  async (t) => {
    const { PGlite } = await import(dependency.href);
    const db = new PGlite();
    try {
      await db.exec("create role anon; create role authenticated; create role service_role;");
      await db.exec(await readFile(new URL("./20261121_create_collector.sql", import.meta.url), "utf8"));
      const hash = createHash("sha256").update(TEST_TOKEN).digest("hex");
      const submit = async (raw, tokenHash = hash) => {
        const record = validatePayload(raw, { studyId: raw.studyId, forceTest: true });
        delete record.writeToken;
        return (await db.query("select public.moafit_ingest_session($1::jsonb, $2::text) as ack", [JSON.stringify(record), tokenHash])).rows[0].ack;
      };
      let first;
      await t.test("creates one private session and deduplicates a replay", async () => {
        first = await submit(fixture());
        const replay = await submit(fixture());
        assert.equal(replay.receiptId, first.receiptId);
        assert.equal(replay.ackRevision, 1);
        assert.equal((await db.query("select count(*)::int as n from moafit_private.sessions")).rows[0].n, 1);
        assert.equal((await db.query("select count(*)::int as n from moafit_private.events")).rows[0].n, 1);
      });
      await t.test("updates a cumulative revision without duplicating earlier events", async () => {
        const ack = await submit(fixture({ revision: 2, events: [event(1), event(2, { action: "compare_switch" })] }));
        assert.equal(ack.ackRevision, 2);
        assert.equal(ack.lastEventSequence, 2);
        assert.equal((await db.query("select count(*)::int as n from moafit_private.events")).rows[0].n, 2);
      });
      await t.test("old progress cannot overwrite a newer snapshot", async () => {
        const old = await submit(fixture());
        assert.equal(old.ackRevision, 2);
        assert.equal(old.ignored, true);
      });
      await t.test("the same revision cannot acknowledge different content as a retry", async () => {
        await assert.rejects(
          submit(fixture({ revision: 2, events: [event(1), event(2, { action: "compare_switch" })], totalMs: 9999 })),
          /revision_payload_conflict/
        );
      });
      await t.test("a different write token cannot change the same session", async () => {
        await assert.rejects(submit(fixture({ revision: 3 }), "b".repeat(64)), /session_write_denied/);
      });
      await t.test("changed historical event content rolls back the whole write", async () => {
        await assert.rejects(submit(fixture({ revision: 3, events: [event(1, { action: "altered" }), event(2)] })), /event_history_changed/);
        assert.equal((await db.query("select revision::int as n from moafit_private.sessions")).rows[0].n, 2);
      });
      const terminal = fixture({
        revision: 3,
        panelOutcome: "complete",
        finalDecision: "decline",
        panelStatus: "TEST_COMPLETE",
        completedAt: "2026-11-21T00:00:04.000Z",
        choices: { ...COMPLETE_CHOICES },
        step: 9,
        visited: [1, 2, 3, 4, 5, 6, 7, 8],
        events: [event(1), event(2, { action: "compare_switch" }), event(3, { action: "final_decision", value: { decision: "decline" } })],
      });
      await t.test("declining a financial product completes the study and creates a stable receipt", async () => {
        const ack = await submit(terminal);
        assert.equal(ack.panelOutcome, "complete");
        assert.equal(ack.receiptId, first.receiptId);
        const row = (await db.query("select final_decision, panel_status from moafit_private.sessions")).rows[0];
        assert.equal(row.final_decision, "decline");
        assert.equal(row.panel_status, "TEST_COMPLETE");
      });
      await t.test("late progress never reverses a terminal state", async () => {
        const ack = await submit(fixture({ revision: 4, events: [event(1), event(2, { action: "compare_switch" })] }));
        assert.equal(ack.panelOutcome, "complete");
        assert.equal(ack.ackRevision, 3);
        assert.equal(ack.ignored, true);
      });
      await t.test("a second terminal state is rejected rather than changing complete to out", async () => {
        await assert.rejects(
          submit({ ...terminal, revision: 4, panelOutcome: "out", finalDecision: null, panelStatus: "TEST_OUT" }),
          /terminal_outcome_conflict/
        );
      });
      await t.test("same terminal retry may append audit events but cannot rewrite final choices", async () => {
        const update = {
          ...terminal,
          revision: 4,
          choices: { ...COMPLETE_CHOICES, account: "flex" },
          events: [...terminal.events, event(4, { action: "panel_return_ready" })],
        };
        const ack = await submit(update);
        assert.equal(ack.lastEventSequence, 4);
        assert.equal((await db.query("select snapshot->'choices'->>'account' as account from moafit_private.sessions")).rows[0].account, "basic");
        const retry = await submit(update);
        assert.equal(retry.receiptId, ack.receiptId);
        assert.equal(retry.ackRevision, 4);
        assert.equal(retry.ignored, true);
      });
      await t.test("anonymous and signed-in browser roles cannot read tables or execute the RPC", async () => {
        for (const role of ["anon", "authenticated"]) {
          assert.equal((await db.query("select has_schema_privilege($1, 'moafit_private', 'USAGE') as allowed", [role])).rows[0].allowed, false);
          assert.equal(
            (await db.query("select has_function_privilege($1, 'public.moafit_ingest_session(jsonb,text)', 'EXECUTE') as allowed", [role])).rows[0]
              .allowed,
            false
          );
        }
        assert.equal(
          (await db.query("select has_function_privilege('service_role', 'public.moafit_ingest_session(jsonb,text)', 'EXECUTE') as allowed")).rows[0]
            .allowed,
          true
        );
      });
      await t.test("acknowledgement echoes the exact valid UUID spelling sent by the client", async () => {
        const sessionId = "A4DF1956-9CFA-4C3A-881B-5608353CBECA";
        assert.equal((await submit(fixture({ sessionId }))).sessionId, sessionId);
      });
      await t.test("the current study stores six choices without modifying a legacy session with the same UUID", async () => {
        const current = await submit(
          currentFixture({ choices: { ...CURRENT_COMPLETE_CHOICES, balanceReport: true, piggyBank: "yes" }, initialChoices: { balanceReport: true } })
        );
        assert.notEqual(current.receiptId, first.receiptId);
        const rows = (
          await db.query(
            "select study_id, snapshot->'choices' as choices from moafit_private.sessions where session_id = $1::uuid order by study_id",
            [current.sessionId]
          )
        ).rows;
        assert.equal(rows.length, 2);
        assert.equal(rows[0].study_id, TEST_STUDY);
        assert.equal(Object.hasOwn(rows[0].choices, "autoFx"), true);
        assert.equal(Object.hasOwn(rows[0].choices, "piggyBank"), false);
        assert.equal(rows[1].study_id, CURRENT_TEST_STUDY);
        assert.equal(rows[1].choices.piggyBank, "yes");
        assert.equal(rows[1].choices.balanceReport, true);
        assert.deepEqual(Object.keys(rows[1].choices).sort(), Object.keys(CURRENT_COMPLETE_CHOICES).sort());
      });
      await t.test("a six-stage terminal decision retains false/no and replays with the same receipt", async () => {
        const terminal = currentFixture({
          revision: 2,
          panelOutcome: "complete",
          finalDecision: "decline",
          panelStatus: "TEST_COMPLETE",
          completedAt: "2026-11-21T00:00:04.000Z",
          choices: { ...CURRENT_COMPLETE_CHOICES },
          initialChoices: { balanceReport: true },
          step: 7,
          visited: [1, 2, 3, 4, 5, 6],
          events: [
            event(1),
            event(2, { stepIndex: 6, action: "final_decision", value: { decision: "decline", choices: { ...CURRENT_COMPLETE_CHOICES } } }),
          ],
        });
        const ack = await submit(terminal);
        const replay = await submit(terminal);
        assert.equal(ack.panelOutcome, "complete");
        assert.equal(replay.receiptId, ack.receiptId);
        assert.equal(replay.ackRevision, 2);
        assert.equal(replay.ignored, true);
        const row = (
          await db.query("select snapshot from moafit_private.sessions where study_id = $1 and session_id = $2::uuid", [
            CURRENT_TEST_STUDY,
            terminal.sessionId,
          ])
        ).rows[0];
        assert.equal(row.snapshot.schemaVersion, 5);
        assert.equal(row.snapshot.choices.balanceReport, false);
        assert.equal(row.snapshot.choices.piggyBank, "no");
        assert.equal(row.snapshot.initialChoices.balanceReport, true);
        await assert.rejects(submit({ ...terminal, choices: { ...CURRENT_COMPLETE_CHOICES, piggyBank: "yes" } }), /revision_payload_conflict/);
      });
      await t.test("a current partial exit needs no fabricated choices or extra visited stages", async () => {
        const ack = await submit(
          currentFixture({
            sessionId: "2101b322-45e7-4e5a-89fd-a00123456789",
            panelOutcome: "out",
            panelStatus: "TEST_OUT",
            completedAt: "2026-11-21T00:00:04.000Z",
            step: 7,
            visited: [1],
          })
        );
        assert.equal(ack.panelOutcome, "out");
        assert.equal(ack.ackRevision, 1);
      });
    } finally {
      await db.close();
    }
  }
);
