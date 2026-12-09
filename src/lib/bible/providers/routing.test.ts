import assert from 'node:assert/strict';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { NextRequest } from 'next/server';
import {
  BibleProviderError,
  type BibleProvider,
  getBibleProvider,
  getDefaultBibleTranslation,
  getEnabledTranslations,
  resetBibleProvider,
} from './index';
import { getProviderTranslationId } from './translationMaps';
import { AoLabBibleProvider } from './aoLabProvider';
import { ApiBibleProvider } from './apiBibleProvider';
import { CacheKeys, getKVClient, type CachedValue } from '@/lib/kv';

const originalEnv = {
  BIBLE_API_PROVIDER: process.env.BIBLE_API_PROVIDER,
  API_BIBLE_KEY: process.env.API_BIBLE_KEY,
  VERCEL: process.env.VERCEL,
};
const cache = new Map<string, CachedValue<unknown>>();
const calls: string[] = [];
let service: typeof import('@/lib/bible');

// Short, deliberately different text fixtures catch accidental translation substitution.
const bsbText = 'BSB fixture';
const nltText = 'NLT fixture';
const nltId = 'd6e14a625393b4da-01';

beforeEach(async () => {
  delete process.env.BIBLE_API_PROVIDER;
  process.env.API_BIBLE_KEY = 'test-key';
  // The HTTP KV client has no background Redis connection; all I/O is mocked below.
  process.env.VERCEL = '1';
  resetBibleProvider();
  cache.clear();
  calls.length = 0;
  const kv = getKVClient();
  mock.method(kv, 'get', async (key: string) => cache.get(key) ?? null);
  mock.method(kv, 'set', async (key: string, data: unknown) => {
    cache.set(key, { data, lastRefreshedAt: Date.now() });
  });
  mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push(url.toString());
    if (url.hostname === 'bible.helloao.org') {
      assert.match(url.pathname, /^\/api\/BSB\//);
      if (url.pathname.endsWith('/books.json')) {
        return Response.json({ books: [{ id: 'JHN', name: 'John', numberOfChapters: 21, order: 43 }] });
      }
      return Response.json({
        book: { name: 'John' },
        chapter: { content: [{ type: 'verse', number: 1, content: [bsbText] }], footnotes: [] },
      });
    }
    assert.equal(url.hostname, 'rest.api.bible');
    assert.ok(url.pathname.startsWith(`/v1/bibles/${nltId}/`));
    assert.equal(new Headers(init?.headers).get('api-key'), 'test-key');
    if (url.pathname.endsWith('/books')) {
      return Response.json({ data: [{ id: 'JHN', name: 'John', abbreviation: 'JHN' }] });
    }
    if (url.pathname.endsWith('/books/JHN/chapters')) {
      return Response.json({ data: [
        { id: 'JHN.intro', bookId: 'JHN', number: 'intro' },
        { id: 'JHN.1', bookId: 'JHN', number: '1', reference: 'John 1' },
      ] });
    }
    return Response.json({ data: {
      reference: 'John 1',
      content: [{ type: 'tag', name: 'para', attrs: { style: 'p' }, items: [
        { type: 'tag', name: 'verse', attrs: { number: '1' }, items: [] },
        { type: 'text', text: nltText },
      ] }],
    } });
  });
  service = await import('@/lib/bible');
});

afterEach(() => {
  mock.restoreAll();
  resetBibleProvider();
  for (const [key, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

test('BSB and NLT select their real providers under either preferred provider', async () => {
  const { GET } = await import('@/app/api/bible/translations/route');
  for (const preferred of ['aolab', 'apibible']) {
    process.env.BIBLE_API_PROVIDER = preferred;
    assert.equal(getBibleProvider(' bsb ').name, 'aolab');
    assert.equal(getBibleProvider(' nlt ').name, 'apibible');
    assert.equal(getBibleProvider('KJV').name, preferred);
    assert.deepEqual(getEnabledTranslations(), ['BSB', 'KJV', 'WEB', 'ASV', 'NLT']);
    const response = await GET();
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.ok(body.translations.some((t: { code: string }) => t.code === 'BSB'));
    assert.ok(body.translations.some((t: { code: string }) => t.code === 'NLT'));
    assert.equal(body.defaultTranslation, preferred === 'apibible' ? 'NLT' : 'BSB');
  }
});

test('provider maps reject mismatched and unknown translations before making requests', async () => {
  const providers: BibleProvider[] = [new AoLabBibleProvider(), new ApiBibleProvider()];
  for (const [index, translation] of ['NLT', 'BSB'].entries()) {
    const provider = providers[index];
    assert.ok(!provider.supportedTranslations.includes(translation));
    for (const code of [translation, 'INVALID', '__proto__', '']) {
      await assert.rejects(provider.getBooks(code), { statusCode: 400 });
      await assert.rejects(provider.getChapters('JHN', code), { statusCode: 400 });
      await assert.rejects(provider.getChapterContent('JHN.1', code), { statusCode: 400 });
    }
  }
  assert.throws(() => getProviderTranslationId('aolab', 'NLT'), BibleProviderError);
  assert.throws(() => getProviderTranslationId('apibible', 'BSB'), BibleProviderError);
  assert.equal(calls.length, 0);
});

test('all service reads use the requested translation, including passages and caches', async () => {
  // Entries the old implementation could write must never be used by the new routing.
  for (const [translation, wrongProvider] of [['NLT', 'aolab'], ['BSB', 'apibible']]) {
    for (const key of [
      CacheKeys.bibleBooks(translation, wrongProvider),
      CacheKeys.bibleChapters(translation, 'JHN', wrongProvider),
      CacheKeys.chapterContent(translation, 'JHN.1', wrongProvider),
      CacheKeys.passage(translation, 'John 1:1', wrongProvider),
    ]) {
      cache.set(key, { data: { wrongTranslation: true }, lastRefreshedAt: Date.now() });
    }
  }
  for (const preferred of ['aolab', 'apibible']) {
    process.env.BIBLE_API_PROVIDER = preferred;
    for (const [translation, expectedText] of [['BSB', bsbText], ['NLT', nltText]]) {
      const books = await service.bibleService.getBooks(translation);
      assert.equal(books[0].id, 'JHN');
      const chapters = await service.bibleService.getChapters('JHN', translation);
      assert.equal(chapters[0].id, 'JHN.1');
      const chapter = await service.bibleService.getChapterContent('JHN.1', translation);
      assert.equal(chapter.translation, translation);
      assert.deepEqual(chapter.elements, [{ type: 'verse', number: 1, inline: [{ type: 'text', text: expectedText }] }]);
      const passage = await service.bibleService.getPassage('John 1:1', translation);
      assert.equal(passage.translation, translation);
      assert.deepEqual(passage.elements, chapter.elements);
    }
  }
  // Second pass is served entirely by correctly scoped caches.
  assert.equal(calls.length, 6);
});

test('public chapter endpoint returns the actual requested text and rejects unsupported codes', async () => {
  const { GET } = await import('@/app/api/bible/chapter/[id]/route');
  for (const translation of ['BSB', 'NLT']) {
    const response = await GET(new NextRequest(`https://forge.test/api/bible/chapter/JHN.1?translation=${translation}`), {
      params: Promise.resolve({ id: 'JHN.1' }),
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.chapter.translation, translation);
    assert.equal(body.chapter.elements[0].inline[0].text, `${translation} fixture`);
  }
  const response = await GET(new NextRequest('https://forge.test/api/bible/chapter/JHN.1?translation=INVALID'), {
    params: Promise.resolve({ id: 'JHN.1' }),
  });
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /Unsupported Bible translation/);
});

test('all service methods reject unsupported codes even if an old cache entry exists', async () => {
  for (const key of [
    CacheKeys.bibleBooks('INVALID', 'aolab'),
    CacheKeys.bibleChapters('INVALID', 'JHN', 'aolab'),
    CacheKeys.chapterContent('INVALID', 'JHN.1', 'aolab'),
    CacheKeys.passage('INVALID', 'John 1:1', 'aolab'),
  ]) cache.set(key, { data: { wrongTranslation: true }, lastRefreshedAt: Date.now() });
  for (const run of [
    () => service.bibleService.getBooks('INVALID'),
    () => service.bibleService.getChapters('JHN', 'INVALID'),
    () => service.bibleService.getChapterContent('JHN.1', 'INVALID'),
    () => service.bibleService.getPassage('John 1:1', 'INVALID'),
  ]) {
    await assert.rejects(run(), { name: 'BibleServiceError', statusCode: 400 });
  }
  assert.equal(calls.length, 0);
});

test('missing NLT credentials leave BSB working and return a clear NLT error', async () => {
  delete process.env.API_BIBLE_KEY;
  process.env.BIBLE_API_PROVIDER = 'apibible';
  assert.deepEqual(getEnabledTranslations(), ['BSB', 'KJV', 'WEB', 'ASV']);
  assert.equal(getDefaultBibleTranslation(), 'BSB');
  assert.equal((await service.bibleService.getChapterContent('JHN.1', 'BSB')).translation, 'BSB');
  await assert.rejects(service.bibleService.getChapterContent('JHN.1', 'NLT'), {
    name: 'BibleServiceError', statusCode: 503,
  });
  assert.equal(calls.length, 1);
});

test('an upstream NLT access failure is surfaced without falling back to BSB', async () => {
  mock.method(globalThis, 'fetch', async () => new Response('NLT access denied', { status: 403 }));
  await assert.rejects(service.bibleService.getChapterContent('JHN.1', 'NLT'), {
    name: 'BibleServiceError', statusCode: 403,
  });
  assert.equal(cache.size, 0);
});
