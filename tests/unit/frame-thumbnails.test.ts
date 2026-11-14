import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createFrameThumbnailCache, createIdleQueue, FRAME_THUMBNAIL_DOCUMENT_LIMIT, frameThumbnailKey, inlineLinkedAssets } from '../../src/app/frame-thumbnails';
import { PROTOTYPE_ASSET_PATH_PREFIX } from '../../src/prototype/host-policy';

const ORIGIN = 'http://127.0.0.1:4173';

describe('Blueprint frame thumbnails', () => {
  it('keys a thumbnail by the full compiled html', () => {
    const html = '<!doctype html><main>Sign in</main>';
    assert.equal(frameThumbnailKey(html, 393, 852), frameThumbnailKey(`${html}`, 393, 852));
    assert.notEqual(frameThumbnailKey(html, 393, 852), frameThumbnailKey(html.replace('Sign in', 'Sign up'), 393, 852));
    assert.notEqual(frameThumbnailKey(`${'a'.repeat(4096)}b`, 393, 852), frameThumbnailKey(`${'a'.repeat(4096)}c`, 393, 852));
  });

  it('keys a thumbnail by the frame size, because presets with equal safe areas compile to the same html', () => {
    const html = '<!doctype html><main>Browser base</main>';
    assert.notEqual(frameThumbnailKey(html, 1440, 900), frameThumbnailKey(html, 1440, 1760));
  });

  it('keeps the most recently used thumbnails up to the count cap and releases the rest', () => {
    const released: string[] = [];
    const cache = createFrameThumbnailCache(2, url => released.push(url));
    cache.set('one', 'blob:one');
    cache.set('two', 'blob:two');
    assert.equal(cache.get('one'), 'blob:one');
    cache.set('three', 'blob:three');

    assert.deepEqual(released, ['blob:two']);
    assert.equal(cache.get('two'), undefined);
    assert.equal(cache.get('one'), 'blob:one');
    assert.equal(cache.get('three'), 'blob:three');
    cache.set('three', 'blob:three-again');
    assert.deepEqual(released, ['blob:two', 'blob:three']);
  });

  it('makes one thumbnail at a time, each after an idle period', async () => {
    const events: string[] = [];
    let idle = 0;
    let active = 0;
    const queue = createIdleQueue(async (item: string) => {
      active += 1;
      assert.equal(active, 1, 'only one capture should run at a time');
      events.push(`start ${item}`);
      await new Promise(resolve => setTimeout(resolve, 5));
      events.push(`end ${item}`);
      active -= 1;
    }, async () => {
      idle += 1;
      events.push('idle');
      await new Promise(resolve => setTimeout(resolve, 1));
    });
    queue.add('a');
    queue.add('b');
    queue.add('a');
    await new Promise(resolve => setTimeout(resolve, 60));

    assert.deepEqual(events, ['idle', 'start a', 'end a', 'idle', 'start b', 'end b']);
    assert.equal(idle, 2);
  });

  it('continues after a capture fails', async () => {
    const done: string[] = [];
    const queue = createIdleQueue(async (item: string) => {
      if (item === 'broken') throw new Error('capture failed');
      done.push(item);
    }, () => Promise.resolve());
    queue.add('broken');
    queue.add('next');
    await new Promise(resolve => setTimeout(resolve, 10));

    assert.deepEqual(done, ['next']);
  });

  it('counts each link to an asset against the document limit, not each asset once', async () => {
    const url = `${ORIGIN}${PROTOTYPE_ASSET_PATH_PREFIX}${'a'.repeat(64)}`;
    const bytes = Buffer.alloc(Math.floor(FRAME_THUMBNAIL_DOCUMENT_LIMIT / 3), 7);
    const dataUrl = `data:image/png;base64,${bytes.toString('base64')}`;
    const fetched: string[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request) => {
      fetched.push(String(input));
      return new Response(bytes, { headers: { 'Content-Type': 'image/png' } });
    }) as typeof fetch;
    try {
      const twice = `<img src="${url}"><i style="background: url(&quot;${url}&quot;)"></i>`;
      assert.equal(await inlineLinkedAssets(twice, ORIGIN), `<img src="${dataUrl}"><i style="background: url(&quot;${dataUrl}&quot;)"></i>`);
      assert.equal(await inlineLinkedAssets(`${twice}<img src="${url}">`, ORIGIN), undefined, 'Three links to an asset of a third of the limit make a document over the limit.');
      assert.deepEqual(fetched, [url, url], 'Each call must fetch an asset once, however many links it has.');
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});
