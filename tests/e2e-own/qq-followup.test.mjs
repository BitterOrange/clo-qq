// A follow-up without a second @, end to end on both model providers: the real bot process, mock QQ and the mock model.
// She answers an @; the same person's next line has no @ and quotes nothing. What the decision model is sent, what the
// primary model is sent, what reaches QQ, a decline that posts nothing, and nothing of it on disk. Offline only.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { fullAt, nextId, plain, push } from '../fixtures/qq-events.mjs';
import { decisionText } from '../harness/mock-openrouter.mjs';
import { assertEveryPostLegal, GROUP_A, MEMBER, MEMBER2, netAttempts, startOwnStack } from '../harness/own.mjs';

const ANSWER = '周三去比较空，记得带伞。FOLLOWANSWER7731';
const MORE = '那换成周末去呢 FOLLOWMORE7731';
const ADDENDUM = readFileSync(new URL('../../persona/decision-followup-addendum.zh.md', import.meta.url), 'utf8');

for (const provider of ['openrouter', 'anthropic']) {
  describe(`follow-up on ${provider}`, () => {
    let s;
    before(async () => {
      s = await startOwnStack({
        label: `follow-${provider}`, provider, groups: { [GROUP_A]: { followUp: true } },
        decision: () => ({ text: decisionText({ action: 'reply' }) }),
        script: () => ({ text: ANSWER }),
      });
    });
    after(async () => {
      await s?.stop();
      s?.cleanup();
    });
    const say = async (build, text, over = {}) => {
      const id = nextId();
      push(s, build(text, { id, member: MEMBER, ...over }));
      return { id, row: await s.waitRow(id) };
    };
    const bodies = (list) => list.map((r) => JSON.stringify(r.body));

    test('judged with her answer beside the line, answered as a passive reply, and nothing of it on disk', async () => {
      const at = await say(fullAt, '哪天去公园人少');
      assert.equal(`${at.row.state}:${at.row.reason}`, 'completed:sent');
      assert.equal(s.model.decisionRequests().length, 0, 'an @ needs no decision');
      const other = await say(plain, '我也想去', { member: MEMBER2 });
      assert.equal(`${other.row.state}:${other.row.reason}`, 'skipped:interject_off');
      const more = await say(plain, MORE);
      assert.equal(more.row.cls, 'followup_addressed');
      assert.equal(`${more.row.state}:${more.row.reason}`, 'completed:sent');

      const [asked] = bodies(s.model.decisionRequests());
      assert.equal(s.model.decisionRequests().length, 1, 'the other member\'s line bought none');
      const inJson = (t) => JSON.stringify(t).slice(1, -1);
      assert.ok(asked.includes(inJson(ADDENDUM.trim())), 'the follow-up addendum');
      assert.ok(asked.includes(inJson(inJson(ANSWER))) && asked.includes('last_answer'), 'and her answer');
      assert.ok(asked.includes('FOLLOWMORE7731'));
      const turn = bodies(s.model.agentRequests()).at(-1);
      assert.ok(turn.includes('class=followup ') && turn.includes('追问（只在这一轮有效）'));

      const post = s.messagePosts().at(-1);
      const sent = s.postBodies().at(-1);
      assert.equal(sent.msg_id, more.id, 'a passive reply to that line');
      assert.equal(sent.content, ANSWER);
      assert.ok(post);
      const db = [s.paths.db, `${s.paths.db}-wal`].filter((f) => existsSync(f)).map((f) => readFileSync(f).toString('utf8')).join('\n');
      const log = readFileSync(s.paths.eventLog, 'utf8');
      assert.match(log, /"event":"followup"/, 'positive control');
      for (const mark of ['FOLLOWANSWER7731', 'FOLLOWMORE7731']) assert.equal(db.includes(mark) || log.includes(mark) || s.logs().includes(mark), false, mark);
    });

    test('she declines, or the provider fails: nothing is posted, and after a decline the next line is plain chat', async () => {
      const posts = s.messagePosts().length;
      s.model.setScript(() => ({ error: { status: 500, body: { error: { message: 'x' } } } }));
      const failed = await say(plain, '那下雨呢');
      assert.equal(`${failed.row.state}:${failed.row.reason}`, 'silent:host_error');
      s.model.setScript(() => ({ text: 'NO_REPLY' }));
      const declined = await say(plain, '你说我们几点出发');
      assert.equal(`${declined.row.state}:${declined.row.reason}`, 'silent:no_reply');
      const next = await say(plain, '那就八点吧');
      assert.equal(`${next.row.state}:${next.row.reason}`, 'skipped:interject_off');
      assert.equal(s.messagePosts().length, posts, 'nothing was said for any of the three');
      // Positive control: the same failure on an @ says its fixed line.
      s.model.setScript(() => ({ error: { status: 500, body: { error: { message: 'x' } } } }));
      const at = await say(fullAt, '还在吗');
      assert.equal(at.row.state, 'failed');
      assert.equal(s.messagePosts().length, posts + 1);
      assertEveryPostLegal(s);
      assert.deepEqual(netAttempts(s), []);
    });
  });
}
