import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { getHostDbPath } from './config.mjs';

// Audio never enters this store. The fingerprint binds the exact finalized segment.
export const voiceInputFingerprint = (metadata) => createHash('sha256').update(JSON.stringify([
  metadata.recordingId, metadata.segmentIndex, metadata.durationMs,
  metadata.mimeType.split(';')[0].trim().toLowerCase(), metadata.size, metadata.audioSha256,
])).digest('hex');
const failure = (message, code) => Object.assign(new Error(message), { code });
export class VoiceInputReceiptStore {
  constructor({ dbPath = getHostDbPath() } = {}) {
    mkdirSync(dirname(dbPath), { recursive: true });
    this.db = new Database(dbPath);
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('synchronous = FULL');
    this.db.exec(`CREATE TABLE IF NOT EXISTS voice_input_receipts (
      session_id TEXT NOT NULL, capture_id TEXT NOT NULL, fingerprint TEXT,
      generation INTEGER NOT NULL, state TEXT NOT NULL, result TEXT,
      updated_at TEXT NOT NULL, PRIMARY KEY(session_id,capture_id))`);
    if (!this.db.pragma('table_info(voice_input_receipts)').some(column => column.name === 'identity_json')) this.db.exec('ALTER TABLE voice_input_receipts ADD COLUMN identity_json TEXT');
    // A process loss after paid work started is ambiguous, never safe to replay.
    this.db.prepare("UPDATE voice_input_receipts SET state='outcome_unknown', updated_at=? WHERE state='provider_started'").run(new Date().toISOString());
  }
  get(sessionId, captureId) {
    const row = this.db.prepare('SELECT * FROM voice_input_receipts WHERE session_id=? AND capture_id=?').get(sessionId, captureId);
    return row ? { state: row.state, attempt_generation: row.generation, ...(row.identity_json ? { identity: JSON.parse(row.identity_json) } : {}), ...(row.result ? { result: JSON.parse(row.result) } : {}) } : { state: 'not_received', attempt_generation: 0 };
  }
  begin(sessionId, captureId, fingerprint, generation = 1, explicitRetry = false, identity = null) {
    if (!Number.isSafeInteger(generation) || generation < 1) throw failure('Invalid recording attempt generation.', 'voice_input_attempt_invalid');
    return this.db.transaction(() => {
      const old = this.db.prepare('SELECT * FROM voice_input_receipts WHERE session_id=? AND capture_id=?').get(sessionId, captureId);
      if (old) {
        if (old.state === 'released') throw failure('Recording was removed.', 'voice_input_released');
        if (old.fingerprint !== fingerprint) throw failure('Recording identity conflicts with its saved payload.', 'voice_input_receipt_conflict');
        if (old.generation === generation) return this.get(sessionId, captureId);
        if (!explicitRetry || generation !== old.generation + 1 || !['failed_retryable','failed_terminal','outcome_unknown'].includes(old.state)) throw failure('Recording attempt cannot be replayed.', 'voice_input_attempt_conflict');
        this.db.prepare("UPDATE voice_input_receipts SET generation=?,state='received',result=NULL,updated_at=? WHERE session_id=? AND capture_id=?").run(generation,new Date().toISOString(),sessionId,captureId);
      } else {
        if (generation !== 1 || explicitRetry) throw failure('Recording attempt is unknown.', 'voice_input_attempt_conflict');
        this.db.prepare('INSERT INTO voice_input_receipts (session_id,capture_id,fingerprint,generation,state,result,updated_at,identity_json) VALUES (?,?,?,?,?,?,?,?)').run(sessionId,captureId,fingerprint,generation,'received',null,new Date().toISOString(),identity ? JSON.stringify(identity) : null);
      }
      return this.get(sessionId,captureId);
    })();
  }
  start(sessionId,captureId,generation) {
    return this.db.prepare("UPDATE voice_input_receipts SET state='provider_started',updated_at=? WHERE session_id=? AND capture_id=? AND generation=? AND state='received'").run(new Date().toISOString(),sessionId,captureId,generation).changes === 1;
  }
  complete(sessionId,captureId,generation,state,result) {
    if (!['succeeded','failed_retryable','failed_terminal','outcome_unknown'].includes(state)) throw new Error('Invalid receipt terminal state.');
    return this.db.prepare("UPDATE voice_input_receipts SET state=?,result=?,updated_at=? WHERE session_id=? AND capture_id=? AND generation=? AND state='provider_started'").run(state,JSON.stringify(result),new Date().toISOString(),sessionId,captureId,generation).changes === 1;
  }
  release(sessionId,captureId) {
    this.db.prepare("INSERT INTO voice_input_receipts (session_id,capture_id,fingerprint,generation,state,result,updated_at) VALUES (?,?,NULL,1,'released',NULL,?) ON CONFLICT(session_id,capture_id) DO UPDATE SET state='released',result=NULL,updated_at=excluded.updated_at").run(sessionId,captureId,new Date().toISOString());
    return this.get(sessionId,captureId);
  }
  close() { this.db.close(); }
}
