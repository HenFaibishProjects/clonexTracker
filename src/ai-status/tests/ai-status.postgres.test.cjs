const assert = require('node:assert/strict');
const { test } = require('node:test');
const { randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { DataSource } = require('typeorm');
const { Module } = require('@nestjs/common');
const { NestFactory } = require('@nestjs/core');
const { Subject, of, throwError } = require('rxjs');
const { AxiosError } = require('axios');
const { AiStatusService } = require('../../../dist/ai-status/ai-status.service');
const { AiStatusController } = require('../../../dist/ai-status/ai-status.controller');
const { AiStatusCheck } = require('../../../dist/ai-status/entities/ai-status-check.entity');
const { monitoringSlot } = require('../../../dist/ai-status/ai-status.settings');

const port = process.env.AI_STATUS_TEST_PG_PORT;
const local = { type: 'postgres', host: '127.0.0.1', port: Number(port), username: process.env.PGUSER ?? 'postgres' };
const openaiUrl = 'https://status.openai.com/api/v2/summary.json';

test('PostgreSQL migration, cross-process exclusion, freshness, cooldown and weighted history',
  { skip: !port && 'Set AI_STATUS_TEST_PG_PORT for a disposable local PostgreSQL server' }, async t => {
    const database = `ai_status_test_${randomUUID().replaceAll('-', '')}`;
    const admin = await new DataSource({ ...local, database: 'postgres' }).initialize();
    t.after(async () => {
      await admin.query(`DROP DATABASE IF EXISTS "${database}"`);
      await admin.destroy();
    });
    await admin.query(`CREATE DATABASE "${database}"`);
    const pg = await new DataSource({ ...local, database, entities: [AiStatusCheck] }).initialize();
    try {
      await pg.synchronize();
      const legacyAt = new Date(Date.now() - 40_000);
      const yesterday = new Date(Date.now() - 86_400_000);
      await pg.query(`
        INSERT INTO public.ai_status_checks(provider, status, latency_ms, checked_at)
        VALUES ('openai','operational',100,$1), ('openai','degraded',200,$1),
               ('openai','unreachable',4000,$1), ('gemini','outage',90,$2)
      `, [legacyAt, yesterday]);

      const migration = readFileSync(join(__dirname, '../migrations/001-monitoring-summary.sql'), 'utf8');
      await pg.query(migration);
      await pg.query(migration);
      const pending = new Subject();
      let callCount = 0;
      let cohereRequests = 0;
      let openaiBehavior = 'pending';
      const fakeHttp = { get(url) {
        callCount++;
        if (url === openaiUrl) {
          if (openaiBehavior === 'pending') return pending;
          const componentStatus = openaiBehavior === 'partial' ? 'partial_outage' : 'major_outage';
          return of({ data: { status: { indicator: 'none', description: '' },
            components: [{ name: 'Chat Completions', status: componentStatus }, { name: 'Responses', status: 'operational' }] } });
        }
        if (url.includes('cohere')) cohereRequests++;
        return throwError(() => new AxiosError('Limited', 'ERR_BAD_REQUEST', undefined, undefined,
          { status: 429, headers: { 'retry-after': '900' } }));
      } };
      const primary = new AiStatusService(fakeHttp, pg);
      const replica = new AiStatusService(fakeHttp, pg);
      const read = async id => (await primary.getLatest()).find(row => row.provider === id);

      const legacy = await read('openai');
      assert.equal(legacy.status_detail, 'unknown');
      assert.equal(legacy.stale, true);
      assert.equal(legacy.last_successful_check.legacy, true);
      assert.equal(legacy.checked_at, null);

      const slot = monitoringSlot(Date.now(), primary.intervalMs);
      const running = primary.checkAndStoreAll(slot);
      while (!pending.observed) await new Promise(resolve => setImmediate(resolve));
      await Promise.all([primary.checkAndStoreAll(slot), replica.checkAndStoreAll(slot)]);
      assert.equal(callCount, 9);
      pending.next({ data: { status: { indicator: 'none', description: 'All systems operational' },
        components: [{ name: 'Chat Completions', status: 'operational' }, { name: 'Responses', status: 'operational' }] } });
      pending.complete();
      await running;
      await replica.checkAndStoreAll(slot);
      assert.equal(callCount, 9);

      const successful = await read('openai');
      assert.equal(successful.status_detail, 'operational');
      assert.equal(successful.status, 'operational');
      assert.equal(successful.stale, false);
      assert.equal(successful.checked_at.toISOString(), successful.last_successful_check.checked_at.toISOString());
      assert.equal((await read('cohere')).status_detail, 'unreachable');

      openaiBehavior = 'partial';
      await replica.checkAndStoreAll(slot + primary.intervalMs);
      assert.equal((await read('openai')).status_detail, 'partial_outage');
      const partial = await read('openai');
      assert.equal(partial.status, 'outage');
      assert.equal(cohereRequests, 1);
      openaiBehavior = 'major';
      await replica.checkAndStoreAll(slot + 2 * primary.intervalMs);

      const beforeFailure = await read('openai');
      fakeHttp.get = () => of({ data: '<html>invalid after success</html>' });
      await replica.checkAndStoreAll(slot + 3 * primary.intervalMs);
      const failed = await read('openai');
      assert.equal(failed.status_detail, 'unknown');
      assert.equal(failed.response_time_ms, null);
      assert.deepEqual(failed.last_successful_check, beforeFailure.last_successful_check);
      await pg.query("UPDATE public.ai_status_current SET last_success_at = now() - interval '11 minutes' WHERE provider = 'openai'");
      assert.equal((await read('openai')).stale, true);

      const all = await primary.getHistory(90);
      assert.equal(all.gemini[0].status_detail, 'outage');
      const day = all.openai.at(-1);
      assert.equal(day.status_detail, 'major_outage');
      assert.equal(day.status, 'outage');
      // Near midnight the legacy rows can be on the preceding UTC date.
      const legacyOnSameDay = legacyAt.toISOString().slice(0, 10) === day.date;
      const good = [successful.response_time_ms, partial.response_time_ms, beforeFailure.response_time_ms];
      assert.equal(day.checks, legacyOnSameDay ? 7 : 4);
      assert.equal(day.successful_checks, legacyOnSameDay ? 5 : 3);
      assert.equal(day.operational_checks, legacyOnSameDay ? 2 : 1);
      assert.equal(day.avg_response_time_ms, Math.round(
        (good.reduce((a, b) => a + b, 0) + (legacyOnSameDay ? 300 : 0)) / (legacyOnSameDay ? 5 : 3),
      ));
      assert.equal(all.cohere[0].status_detail, 'unreachable');
      assert.equal(all.cohere[0].avg_response_time_ms, null);
      assert.equal((await pg.query('SELECT COUNT(*)::int AS count FROM public.ai_status_checks'))[0].count, 4);
      assert.ok(Object.values(await primary.getHistory(1)).every(days => days.length <= 1));

      class TestModule {}
      Module({ controllers: [AiStatusController],
        providers: [{ provide: AiStatusService, useValue: primary }] })(TestModule);
      const app = await NestFactory.create(TestModule, { logger: false });
      try {
        app.setGlobalPrefix('api');
        await app.listen(0, '127.0.0.1');
        const url = await app.getUrl();
        const latest = await fetch(`${url}/api/ai-status/latest`);
        assert.equal(latest.status, 200);
        assert.equal(latest.headers.get('cache-control'), 'no-store');
        assert.equal((await latest.json()).length, 9);
        const history = await fetch(`${url}/api/ai-status/history?days=1`);
        assert.equal(history.status, 200);
        assert.equal(history.headers.get('cache-control'), 'no-store');
        assert.equal((await history.json()).openai[0].status_detail, 'major_outage');
      } finally {
        await app.close();
      }
    } finally {
      await pg.destroy();
    }
  });
