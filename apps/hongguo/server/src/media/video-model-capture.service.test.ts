import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TransportRequest, TransportResponse } from 'openhongguo';
import { VideoModelCapture } from './video-model-capture.service.js';

function request(videoId: string): TransportRequest {
  return {
    url: 'https://example.invalid/novel/player/video_model/',
    method: 'POST',
    headers: {},
    body: Buffer.from(JSON.stringify({ video_id: videoId })),
  } as TransportRequest;
}

function response(episodeId: string, spadeA = 'secret'): TransportResponse {
  const model = {
    episode_id: episodeId,
    video_id: `video-${episodeId}`,
    video_list: [{ encrypt_info: { spade_a: spadeA } }],
    big_thumbs: [
      {
        img_num: 1,
        img_x_len: 1,
        img_y_len: 1,
        img_x_size: 10,
        img_y_size: 10,
        interval: 5,
        img_urls: ['https://example.invalid/sprite.heic'],
      },
    ],
  };
  return {
    status: 200,
    headers: {},
    body: Buffer.from(JSON.stringify({ data: { video_model: JSON.stringify(model) } })),
  } as TransportResponse;
}

afterEach(() => {
  vi.useRealTimers();
});

async function capture(service: VideoModelCapture, requestId: string, episodeId = requestId): Promise<void> {
  const wrapped = service.wrap(async () => response(episodeId));
  await wrapped(request(requestId));
}

function v5Request(episodeId: string, gzip = false): TransportRequest {
  const json = JSON.stringify({ mixed_video_id_map: { '1004': [episodeId] } });
  return {
    url: 'https://example.invalid/novel/player/multi_video_model/player/v1',
    method: 'POST',
    headers: gzip ? { 'Content-Encoding': 'gzip' } : {},
    body: gzip ? gzipSync(json) : Buffer.from(json),
  } as TransportRequest;
}

function v5Response(episodeId: string, spadeA = 'secret'): TransportResponse {
  const model = {
    episode_id: episodeId,
    video_id: `video-${episodeId}`,
    video_list: [{ encrypt_info: { spade_a: spadeA } }],
    big_thumbs: [
      {
        img_num: 1,
        img_x_len: 1,
        img_y_len: 1,
        img_x_size: 10,
        img_y_size: 10,
        interval: 5,
        img_urls: ['https://example.invalid/sprite.heic'],
      },
    ],
  };
  return {
    status: 200,
    headers: {},
    body: Buffer.from(JSON.stringify({ data: { '1004': { [episodeId]: { video_model: JSON.stringify(model) } } } })),
  } as TransportResponse;
}

describe('VideoModelCapture V5 playback responses', () => {
  it('captures spade_a and sprite metadata from the grouped V5 response', async () => {
    const service = new VideoModelCapture();
    const wrapped = service.wrap(async () => v5Response('episode-v5'));

    await wrapped(v5Request('episode-v5'));

    const value = service.take('episode-v5');
    expect(value?.spadeA).toBe('secret');
    expect(value?.videoId).toBe('video-episode-v5');
    expect(value?.sprite?.urls).toHaveLength(1);
  });

  it('captures when the V5 request body is gzip-encoded', async () => {
    const service = new VideoModelCapture();
    const wrapped = service.wrap(async () => v5Response('episode-gzip'));

    await wrapped(v5Request('episode-gzip', true));

    expect(service.take('episode-gzip')?.spadeA).toBe('secret');
  });

  it('captures from the flat V5 response keyed by episode id', async () => {
    const service = new VideoModelCapture();
    const model = {
      episode_id: 'episode-flat',
      video_id: 'video-episode-flat',
      video_list: [{ encrypt_info: { spade_a: 'secret' } }],
    };
    const wrapped = service.wrap(
      async () =>
        ({
          status: 200,
          headers: {},
          body: Buffer.from(JSON.stringify({ data: { 'episode-flat': { video_model: JSON.stringify(model) } } })),
        }) as TransportResponse,
    );

    await wrapped(v5Request('episode-flat'));

    expect(service.take('episode-flat')?.spadeA).toBe('secret');
  });

  it('ignores non-playback transport responses', async () => {
    const service = new VideoModelCapture();
    const wrapped = service.wrap(
      async () =>
        ({
          status: 200,
          headers: {},
          body: Buffer.from(
            JSON.stringify({
              data: {
                '1004': {
                  'episode-1': {
                    video_model: JSON.stringify({
                      episode_id: 'episode-1',
                      video_list: [{ encrypt_info: { spade_a: 'secret' } }],
                    }),
                  },
                },
              },
            }),
          ),
        }) as TransportResponse,
    );

    await wrapped({
      url: 'https://example.invalid/reading/bookapi/search/tab/v',
      method: 'POST',
      headers: {},
      body: Buffer.from(JSON.stringify({ mixed_video_id_map: { '1004': ['episode-1'] } })),
    } as TransportRequest);

    expect(service.take('episode-1')).toBeUndefined();
  });
});

describe('VideoModelCapture retention', () => {
  it('clears spadeA when the SDK key path succeeds while preserving sprite metadata', async () => {
    const service = new VideoModelCapture();
    await capture(service, 'episode-1');

    service.clearKey('episode-1');

    const value = service.take('episode-1');
    expect(value?.spadeA).toBeUndefined();
    expect(value?.sprite?.urls).toHaveLength(1);
  });

  it('removes entries after the TTL', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const service = new VideoModelCapture();
    await capture(service, 'episode-1');

    vi.advanceTimersByTime(5 * 60 * 1_000 + 1);

    expect(service.take('episode-1')).toBeUndefined();
  });

  it('removes every alias when one alias is taken', async () => {
    const service = new VideoModelCapture();
    await capture(service, 'request-id', 'response-id');

    expect(service.take('request-id')).toBeDefined();
    expect(service.take('response-id')).toBeUndefined();
  });

  it('evicts the oldest object when the maximum entry count is exceeded', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const service = new VideoModelCapture();
    for (let index = 0; index <= 100; index += 1) {
      await capture(service, `episode-${index}`);
      vi.advanceTimersByTime(1);
    }

    expect(service.take('episode-0')).toBeUndefined();
    expect(service.take('episode-1')).toBeDefined();
    expect(service.take('episode-100')).toBeDefined();
  });
});
