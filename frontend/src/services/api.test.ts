import { describe, it, expect } from 'vitest';
import { resolveApiBase, getWsStreamUrl } from './api';

describe('API & WebSocket URL resolution for deployment environments', () => {
  it('defaults to relative /api/v1 when VITE_API_BASE is unset', () => {
    expect(resolveApiBase(undefined)).toBe('/api/v1');
    expect(resolveApiBase('   ')).toBe('/api/v1');
  });

  it('normalizes hosted backend origins with or without /api/v1 suffix', () => {
    expect(resolveApiBase('https://aidt-api.up.railway.app')).toBe('https://aidt-api.up.railway.app/api/v1');
    expect(resolveApiBase('https://aidt-api.up.railway.app/')).toBe('https://aidt-api.up.railway.app/api/v1');
    expect(resolveApiBase('https://aidt-api.up.railway.app/api/v1')).toBe('https://aidt-api.up.railway.app/api/v1');
    expect(resolveApiBase('https://aidt-api.up.railway.app/api/v1/')).toBe('https://aidt-api.up.railway.app/api/v1');
  });

  it('derives wss:// stream URLs from VITE_API_BASE or respects explicit VITE_WS_BASE', () => {
    expect(getWsStreamUrl('', 'https://aidt-api.up.railway.app')).toBe(
      'wss://aidt-api.up.railway.app/api/v1/stream/state'
    );
    expect(getWsStreamUrl('', 'http://localhost:8000/api/v1')).toBe(
      'ws://localhost:8000/api/v1/stream/state'
    );
    expect(getWsStreamUrl('wss://custom-ws.example.com', 'https://aidt-api.up.railway.app')).toBe(
      'wss://custom-ws.example.com/api/v1/stream/state'
    );
    expect(getWsStreamUrl('wss://custom-ws.example.com/api/v1/stream/state', '')).toBe(
      'wss://custom-ws.example.com/api/v1/stream/state'
    );
  });
});
