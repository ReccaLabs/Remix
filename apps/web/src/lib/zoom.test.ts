import { ApiError } from '@remix/types/api';
import { describe, expect, it, vi } from 'vitest';
import { readZoomReturn, zoomProblem } from './zoom';

const STATE = 'a'.repeat(43);
const at = (hash: string) => ({ hash, pathname: '/admin/settings/integrations', search: '' });
const history = () => ({ state: null, replaceState: vi.fn() });

describe('LIV-01 return from Zoom', () => {
  it('reads the state and code and takes them out of the address at once', () => {
    const h = history();
    expect(readZoomReturn(at(`#state=${STATE}&code=ab%2Bc`), h)).toEqual({
      kind: 'code',
      state: STATE,
      code: 'ab+c',
    });
    expect(h.replaceState).toHaveBeenCalledWith(null, '', '/admin/settings/integrations');
  });

  it('treats a refusal and a broken fragment the same, and strips both', () => {
    for (const hash of ['#refused=1', '#state=short&code=x', `#state=${STATE}`]) {
      const h = history();
      expect(readZoomReturn(at(hash), h)).toEqual({ kind: 'refused' });
      expect(h.replaceState).toHaveBeenCalled();
    }
  });

  it('leaves any other address alone', () => {
    const h = history();
    expect(readZoomReturn(at(''), h)).toBeNull();
    expect(readZoomReturn(at('#zoom-title'), h)).toBeNull();
    expect(h.replaceState).not.toHaveBeenCalled();
  });

  it('names only the failures it knows', () => {
    const error = (status: number, code: string, path?: string) =>
      new ApiError({
        type: 'about:blank',
        title: 'x',
        status,
        code,
        ...(path ? { errors: [{ path, message: 'x' }] } : {}),
      } as never);
    expect(zoomProblem(error(400, 'VALIDATION_FAILED', 'state'))).toBe('state');
    expect(zoomProblem(error(400, 'VALIDATION_FAILED', 'account'))).toBe('account');
    expect(zoomProblem(error(503, 'MEETING_PROVIDER_UNAVAILABLE'))).toBe('unavailable');
    expect(zoomProblem(error(409, 'CONFLICT'))).toBeNull();
    expect(zoomProblem(new TypeError('offline'))).toBeNull();
  });
});
