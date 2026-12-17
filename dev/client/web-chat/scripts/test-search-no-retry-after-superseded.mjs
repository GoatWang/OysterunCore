// Owner walk 2026-11-04 (S6 Round 3, r1117 pre-walk on VM-P447): Tab 1 `索`, Tab 2 `ok` in
// one browser share one search client, and the Host keeps one job per client. A superseded
// job ends `cancelled`, the page throws "Search stopped", and React Query's default retry
// (3, after 1/2/4 s) started a new job that stopped the other tab's job: six extra
// start-and-replace jobs over ~25 s and Tab 2's result 4 min 45 s late.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { QueryClient, QueryObserver } from '@tanstack/query-core';

const here = path.dirname(fileURLToPath(import.meta.url));
const dir = path.resolve(here, '../src/oysterun/surfaces/search');
const search = fs.readFileSync(path.join(dir, 'OysterunMessageSearch.tsx'), 'utf8');
const background = fs.readFileSync(path.join(dir, 'backgroundMessageSearch.ts'), 'utf8');

const extract = (source, re, label) => {
  const match = source.match(re);
  assert.ok(match, label);
  return match[1].trim();
};
// The shipped predicates, with only their type annotations removed.
const isExpectedBackgroundSearchStop = new Function('error', `return ${extract(background,
  /export const isExpectedBackgroundSearchStop = \(error: unknown\): boolean =>([\s\S]*?);\n/, 'stop predicate')
  .replace(/ as Error & \{ code\?: string \}/g, '')}`);
const retrySearch = new Function('isExpectedBackgroundSearchStop',
  `return (failureCount, error) => ${extract(search, /const retrySearch = \(failureCount: number, error: Error\) =>([\s\S]*?);\n/, 'retry predicate')}`
)(isExpectedBackgroundSearchStop);
const stoppedError = () => Object.assign(new Error('Search stopped'), { name: 'AbortError', code: 'SEARCH_ABORTED' });

const countRuns = async (retry, error) => {
  const client = new QueryClient();
  let runs = 0;
  const observer = new QueryObserver(client, {
    queryKey: ['search', Math.random()],
    queryFn: async () => { runs += 1; throw error(); },
    retry,
    retryDelay: 1,
  });
  await new Promise((resolve) => {
    const stop = observer.subscribe((result) => {
      if (result.status === 'error' && result.fetchStatus === 'idle') { stop(); resolve(); }
    });
  });
  client.clear();
  return runs;
};

test('every background search query uses the search retry predicate', () => {
  for (const name of ['const { data, error, isError, fetchStatus, fetchNextPage, refetch, hasNextPage, isFetching } = useInfiniteQuery({', 'const allSearch = useInfiniteQuery({', 'const sessionSearch = useInfiniteQuery({']) {
    const start = search.indexOf(name);
    assert.ok(start > 0, name);
    const options = search.slice(start, search.indexOf('queryFn', start));
    assert.match(options, /retry: retrySearch,/, `${name} must not retry a superseded job`);
  }
});

test('default retry re-runs a superseded search three times (the defect mechanism)', async () => {
  assert.equal(await countRuns(3, stoppedError), 4);
});

test('a superseded search runs once and starts no new job', async () => {
  assert.equal(isExpectedBackgroundSearchStop(stoppedError()), true);
  assert.equal(await countRuns(retrySearch, stoppedError), 1);
  const aborted = () => new DOMException('Search stopped', 'AbortError');
  assert.equal(await countRuns(retrySearch, aborted), 1);
});

test('other search failures keep the default three retries', async () => {
  assert.equal(await countRuns(retrySearch, () => new Error('Host 503')), 4);
});
